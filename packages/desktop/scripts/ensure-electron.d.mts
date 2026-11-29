export interface EnsureElectronDeps {
	platform: string;
	arch: string;
	env: Record<string, string | undefined>;
	electronDir: string;
	cacheRoot: string;
	installScript: string;
	nodeExecutable: string;
	exists(path: string): boolean;
	/** The file's text, or null when it cannot be read. */
	readText(path: string): string | null;
	writeText(path: string, text: string): void;
	/** Entry names of a directory; [] when it cannot be read. */
	listDir(path: string): string[];
	/** Hex sha256 of the file, or null when it cannot be read. */
	sha256(path: string): string | null;
	mkdir(path: string): void;
	rename(from: string, to: string): void;
	/** Extracts the zip into destDir; returns the exit code (non-zero on failure). */
	extract(zipPath: string, destDir: string): number;
	/** Runs the command with inherited stdio; returns its exit code (1 when it could not run). */
	runInstall(file: string, args: string[]): number;
	log(message: string): void;
	error(message: string): void;
}

export function electronPlatformPath(platform: string): string | null;
export function defaultCacheRoot(platform: string, env: Record<string, string | undefined>, home: string): string;
export function findCachedZip(deps: EnsureElectronDeps, zipName: string): string | null;
export function findElectronProblems(deps: EnsureElectronDeps, version: string, platformPath: string): string[];
export function createDeps(overrides?: Partial<EnsureElectronDeps>): EnsureElectronDeps;
export function runEnsureElectron(deps: EnsureElectronDeps): number;
