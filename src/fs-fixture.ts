import fs from 'node:fs/promises';
import type { CopyOptions, PathLike } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { FsPromises } from './utils/fs-types.js';
import { recursiveRm } from './utils/rm-polyfill.js';

type FixtureReaddir = typeof fs.readdir & (() => Promise<string[]>);

// A URL from another realm or a replaced global URL fails instanceof, like in Node's own check
const isUrl = (value: object): value is URL => 'href' in value && 'protocol' in value;

const isFileHandle = (
	value: PathLike | fs.FileHandle,
): value is fs.FileHandle => (
	typeof value === 'object'
	&& !Buffer.isBuffer(value)
	&& !isUrl(value)
);

/**
 * Node's fs/promises types accept these path forms, so the fixture file methods do too.
 * A string or Buffer path is relative to the fixture. A file URL is always absolute,
 * so it is used as is. FileHandles are read and written directly, not through the fs API.
 */
const resolvePath = (
	fixture: FsFixture,
	filePath: PathLike,
) => {
	if (typeof filePath === 'string') {
		return fixture.getPath(filePath);
	}

	if (Buffer.isBuffer(filePath)) {
		// path.join() needs a string, and decoding non-UTF-8 bytes would alias distinct paths
		const decoded = filePath.toString();
		if (!Buffer.from(decoded).equals(filePath)) {
			throw new TypeError('Buffer paths must be valid UTF-8');
		}
		return fixture.getPath(decoded);
	}

	return fileURLToPath(filePath);
};

// Polyfill for Node v18
if (typeof Symbol.asyncDispose !== 'symbol') {
	Object.defineProperty(Symbol, 'asyncDispose', {
		configurable: false,
		enumerable: false,
		writable: false,
		value: Symbol.for('asyncDispose'),
	});
}

export class FsFixture {
	/**
	 * Path to the fixture directory.
	 */
	readonly path: string;

	readonly fs: FsPromises;

	/**
	 * Create a Fixture instance from a path. Does not create the fixture directory.
	 *
	 * @param fixturePath - The path to the fixture directory
	 * @param fsApi - Optional fs/promises-compatible API. Defaults to real node:fs/promises.
	 */
	constructor(
		fixturePath: string,
		fsApi?: FsPromises,
	) {
		this.path = fixturePath;
		this.fs = fsApi ?? fs;
	}

	/**
	 * Get the full path to a subpath in the fixture directory.
	 *
	 * @param subpaths - Path segments to join with the fixture directory
	 * @returns The absolute path to the subpath
	 *
	 * @example
	 * ```ts
	 * fixture.getPath('dir', 'file.txt')
	 * // => '/tmp/fs-fixture-123/dir/file.txt'
	 * ```
	 */
	getPath = (...subpaths: string[]) => path.join(this.path, ...subpaths);

	/**
	 * Check if the fixture exists. Pass in a subpath to check if it exists.
	 *
	 * @param subpath - Optional subpath to check within the fixture directory
	 * @returns Promise resolving to true if the path exists, false otherwise
	 */
	exists = (subpath = '') => this.fs.access(this.getPath(subpath)).then(
		() => true,
		() => false,
	);

	/**
	 * Delete the fixture directory or a subpath within it.
	 *
	 * @param subpath - Optional subpath to delete within the fixture directory.
	 *   Defaults to deleting the entire fixture.
	 * @returns Promise that resolves when deletion is complete
	 */
	rm = async (subpath = '') => {
		const targetPath = this.getPath(subpath);
		if (this.fs.rm) {
			return this.fs.rm(targetPath, {
				recursive: true,
				force: true,
			});
		}
		if (!this.fs.unlink || !this.fs.rmdir) {
			throw new Error('rm() requires the fs API to support rm(), or unlink() + rmdir()');
		}
		return recursiveRm(
			this.fs as FsPromises & Required<Pick<FsPromises, 'unlink' | 'rmdir'>>,
			targetPath,
		);
	};

	/**
	 * Copy a file or directory into the fixture directory.
	 *
	 * @param sourcePath - The source path to copy from
	 * @param destinationSubpath - Optional destination path within the fixture.
	 *   If omitted, uses the basename of sourcePath.
	 *   If ends with path separator, appends basename of sourcePath.
	 * @param options - Copy options (e.g., recursive, filter)
	 * @returns Promise that resolves when copy is complete
	 */
	cp = async (
		sourcePath: string,
		destinationSubpath?: string,
		options?: CopyOptions,
	) => {
		if (!this.fs.cp) {
			throw new Error('cp() requires the fs API to support cp()');
		}

		if (!destinationSubpath) {
			destinationSubpath = path.basename(sourcePath);
		} else if (destinationSubpath.endsWith('/') || destinationSubpath.endsWith(path.sep)) {
			destinationSubpath += path.basename(sourcePath);
		}

		return this.fs.cp(
			sourcePath,
			this.getPath(destinationSubpath),
			options,
		);
	};

	/**
	 * Create a new folder in the fixture directory (including parent directories).
	 *
	 * @param folderPath - The folder path to create within the fixture
	 * @returns Promise that resolves when directory is created
	 */
	mkdir = (folderPath: string) => this.fs.mkdir(this.getPath(folderPath), {
		recursive: true,
	});

	/**
	 * Move or rename a file or directory within the fixture.
	 * This is a wrapper around `node:fs/promises.rename`.
	 *
	 * @param sourcePath - The source path relative to the fixture root
	 * @param destinationPath - The destination path relative to the fixture root
	 * @returns Promise that resolves when the move is complete
	 *
	 * @example
	 * ```ts
	 * // Rename a file
	 * await fixture.mv('old-name.txt', 'new-name.txt')
	 *
	 * // Move a file into a directory
	 * await fixture.mv('file.txt', 'src/file.txt')
	 *
	 * // Rename a directory
	 * await fixture.mv('src', 'lib')
	 * ```
	 */
	mv = (sourcePath: string, destinationPath: string) => this.fs.rename(
		this.getPath(sourcePath),
		this.getPath(destinationPath),
	);

	/**
	 * Read a file from the fixture directory.
	 *
	 * @param filePath - The file path within the fixture to read
	 * @param options - Optional encoding or read options.
	 *   When encoding is specified, returns a string; otherwise returns a Buffer.
	 * @returns Promise resolving to file contents as string or Buffer
	 */
	readFile: typeof fs.readFile = (async (
		filePath: PathLike | fs.FileHandle,
		options?: Parameters<typeof fs.readFile>[1],
	) => (
		isFileHandle(filePath)
			? filePath.readFile(options as any) // eslint-disable-line @typescript-eslint/no-explicit-any
			: this.fs.readFile(
				resolvePath(this, filePath),
				options as any, // eslint-disable-line @typescript-eslint/no-explicit-any
			)
	)) as typeof fs.readFile;

	/**
	 * Read the contents of a directory in the fixture.
	 *
	 * @param directoryPath - The directory path within the fixture to read.
	 *   Omit it to read the fixture root.
	 *   Pass an empty string when specifying options for the fixture root.
	 * @param options - Optional read directory options.
	 *   Use `{ withFileTypes: true }` to get Dirent objects.
	 * @returns Promise resolving to array of file/directory names or Dirent objects
	 */
	readdir: FixtureReaddir = (async (
		directoryPath?: PathLike,
		options?,
	) => this.fs.readdir(
		resolvePath(this, directoryPath ?? ''),
		options as any, // eslint-disable-line @typescript-eslint/no-explicit-any
	)) as FixtureReaddir;

	/**
	 * Create or overwrite a file in the fixture directory.
	 *
	 * @param filePath - The file path within the fixture to write
	 * @param data - The content to write (string or Buffer)
	 * @param options - Optional encoding or write options
	 * @returns Promise that resolves when file is written
	 */
	writeFile: typeof fs.writeFile = (async (
		filePath: PathLike | fs.FileHandle,
		data: string | Buffer,
		...args
	) => (
		isFileHandle(filePath)
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			? filePath.writeFile(data, ...args as [any?])
			: this.fs.writeFile(
				resolvePath(this, filePath),
				data,
				...args as [any?], // eslint-disable-line @typescript-eslint/no-explicit-any
			)
	)) as typeof fs.writeFile;

	/**
	 * Read and parse a JSON file from the fixture directory.
	 * A leading UTF-8 byte order mark is ignored.
	 *
	 * @param filePath - The JSON file path within the fixture to read
	 * @returns Promise resolving to the parsed JSON content
	 *
	 * @example
	 * ```ts
	 * const data = await fixture.readJson<{ name: string }>('config.json')
	 * console.log(data.name) // Typed as string
	 * ```
	 */
	readJson = async <T = unknown>(filePath: string): Promise<T> => {
		const content = await this.readFile(filePath, 'utf8');
		// JSON.parse() rejects a UTF-8 byte order mark, which some editors and tools prepend
		return JSON.parse(content.replace(/^\uFEFF/, '')) as T;
	};

	/**
	 * Create or overwrite a JSON file in the fixture directory.
	 *
	 * @param filePath - The JSON file path within the fixture to write
	 * @param json - The data to serialize as JSON
	 * @param space - Number of spaces or string to use for indentation. Defaults to 2.
	 * @returns Promise that resolves when file is written
	 *
	 * @example
	 * ```ts
	 * // Default 2-space indentation
	 * await fixture.writeJson('config.json', { key: 'value' })
	 *
	 * // 4-space indentation
	 * await fixture.writeJson('config.json', { key: 'value' }, 4)
	 *
	 * // Tab indentation
	 * await fixture.writeJson('config.json', { key: 'value' }, '\t')
	 *
	 * // Minified (no formatting)
	 * await fixture.writeJson('config.json', { key: 'value' }, 0)
	 * ```
	 */
	writeJson = (filePath: string, json: unknown, space: string | number = 2) => this.writeFile(
		filePath,
		JSON.stringify(json, null, space),
	);

	/**
	 * Resource management cleanup
	 * https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-2.html
	 */
	async [Symbol.asyncDispose]() {
		await this.rm();
	}
}

export type FsFixtureType = FsFixture;
