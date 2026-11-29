#!/usr/bin/env node
/**
 * Desktop electron check, run first in postinstall. Electron's install.js can
 * exit 0 while its zip extraction has stalled (yauzl 2.x on Node 26 never
 * finishes the first compressed entry), leaving node_modules/electron/dist
 * incomplete. When that happens this script completes the install from the
 * cached zip, after checking its sha256 against checksums.json, then re-checks
 * and exits 1 with a message if the install is still incomplete. The pure logic
 * takes injected dependencies (see ensure-electron.d.mts); side effects run only
 * when this file is executed directly.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ELECTRON_DIR = join(__dirname, "..", "node_modules", "electron");
const INSTALL_SCRIPT = join(ELECTRON_DIR, "install.js");

export function electronPlatformPath(platform) {
	switch (platform) {
		case "mas":
		case "darwin":
			return "Electron.app/Contents/MacOS/Electron";
		case "freebsd":
		case "openbsd":
		case "linux":
			return "electron";
		case "win32":
			return "electron.exe";
		default:
			return null;
	}
}

export function defaultCacheRoot(platform, env, home) {
	if (env.electron_config_cache) return env.electron_config_cache;
	if (platform === "win32") return join(env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "electron", "Cache");
	if (platform === "darwin") return join(home, "Library", "Caches", "electron");
	return join(env.XDG_CACHE_HOME || join(home, ".cache"), "electron");
}

export function findCachedZip(deps, zipName) {
	for (const entry of deps.listDir(deps.cacheRoot)) {
		const candidate = join(deps.cacheRoot, entry, zipName);
		if (deps.exists(candidate)) return candidate;
	}
	return null;
}

export function findElectronProblems(deps, version, platformPath) {
	const problems = [];
	const distDir = join(deps.electronDir, "dist");
	const distVersion = deps.readText(join(distDir, "version"));
	if (distVersion === null) {
		problems.push("dist/version is missing");
	} else if (distVersion.trim().replace(/^v/, "") !== version) {
		problems.push(`dist/version is ${distVersion.trim()}, expected ${version}`);
	}
	if ((deps.readText(join(deps.electronDir, "path.txt")) ?? "").trim() !== platformPath) {
		problems.push("path.txt is missing or does not name the executable");
	}
	if (!deps.exists(join(distDir, platformPath))) {
		problems.push(`dist/${platformPath} is missing`);
	}
	return problems;
}

function readExpectedSha256(deps, zipName) {
	const raw = deps.readText(join(deps.electronDir, "checksums.json"));
	if (raw === null) return null;
	try {
		const value = JSON.parse(raw)[zipName];
		return typeof value === "string" ? value : null;
	} catch {
		return null;
	}
}

function readVersion(deps) {
	const raw = deps.readText(join(deps.electronDir, "package.json"));
	if (raw === null) return null;
	try {
		const version = JSON.parse(raw).version;
		return typeof version === "string" ? version : null;
	} catch {
		return null;
	}
}

function repairFromCache(deps, zipPath, version, platformPath) {
	const distDir = join(deps.electronDir, "dist");
	deps.mkdir(distDir);
	const extractStatus = deps.extract(zipPath, distDir);
	if (extractStatus !== 0) {
		deps.error(`ensure-electron: extracting ${zipPath} failed (exit ${extractStatus}); the Electron install is incomplete.`);
		return 1;
	}
	const typeDefs = join(distDir, "electron.d.ts");
	if (deps.exists(typeDefs)) {
		deps.rename(typeDefs, join(deps.electronDir, "electron.d.ts"));
	}
	if ((deps.readText(join(distDir, "version")) ?? "").trim().replace(/^v/, "") !== version) {
		deps.writeText(join(distDir, "version"), version);
	}
	deps.writeText(join(deps.electronDir, "path.txt"), platformPath);
	const remaining = findElectronProblems(deps, version, platformPath);
	if (remaining.length > 0) {
		deps.error(`ensure-electron: the Electron install is still incomplete after repair: ${remaining.join("; ")}.`);
		return 1;
	}
	deps.log("ensure-electron: Electron install complete.");
	return 0;
}

/**
 * Returns the exit code: 0 when electron is complete (or the check is skipped),
 * 1 when it is incomplete and could not be completed.
 */
export function runEnsureElectron(deps) {
	if (deps.env.ELECTRON_SKIP_BINARY_DOWNLOAD) {
		deps.log("ensure-electron: ELECTRON_SKIP_BINARY_DOWNLOAD is set; skipping the Electron check.");
		return 0;
	}
	if (deps.env.ELECTRON_OVERRIDE_DIST_PATH) {
		deps.log("ensure-electron: ELECTRON_OVERRIDE_DIST_PATH is set; skipping the Electron check.");
		return 0;
	}
	if (!deps.exists(join(deps.electronDir, "package.json"))) {
		deps.log("ensure-electron: electron is not installed; skipping the Electron check.");
		return 0;
	}
	const platform = deps.env.npm_config_platform || deps.platform;
	const arch = deps.env.npm_config_arch || deps.arch;
	const platformPath = electronPlatformPath(platform);
	if (platformPath === null) {
		deps.log(`ensure-electron: no Electron build exists for ${platform}; skipping the Electron check.`);
		return 0;
	}
	const version = readVersion(deps);
	if (version === null) {
		deps.error(`ensure-electron: ${join(deps.electronDir, "package.json")} has no version; the Electron install cannot be checked.`);
		return 1;
	}
	const problems = findElectronProblems(deps, version, platformPath);
	if (problems.length === 0) {
		return 0;
	}
	deps.log(`ensure-electron: Electron install incomplete (${problems.join("; ")}); completing it from the cached zip.`);

	const zipName = `electron-v${version}-${platform}-${arch}.zip`;
	let zipPath = findCachedZip(deps, zipName);
	if (zipPath === null) {
		deps.log(`ensure-electron: ${zipName} is not in the Electron cache; running install.js to download it.`);
		const installStatus = deps.runInstall(deps.nodeExecutable, [deps.installScript]);
		zipPath = findCachedZip(deps, zipName);
		if (zipPath === null) {
			deps.error(
				`ensure-electron: ${zipName} is still not in the Electron cache (install.js exit ${installStatus}). ` +
					"Run npm ci --prefix packages/desktop again with network access.",
			);
			return 1;
		}
	}

	const expected = readExpectedSha256(deps, zipName);
	if (expected === null) {
		deps.error(`ensure-electron: checksums.json has no entry for ${zipName}; the cached zip cannot be verified.`);
		return 1;
	}
	const actual = deps.sha256(zipPath);
	if (actual !== expected) {
		deps.error(
			`ensure-electron: ${zipPath} does not match checksums.json (sha256 ${actual ?? "unreadable"}); it was not extracted. ` +
				"Delete that file and run the install again.",
		);
		return 1;
	}
	return repairFromCache(deps, zipPath, version, platformPath);
}

function extractZip(zipPath, destDir) {
	const [file, args] =
		process.platform === "win32"
			? ["tar.exe", ["-xf", zipPath, "-C", destDir]]
			: ["unzip", ["-q", "-o", zipPath, "-d", destDir]];
	const result = spawnSync(file, args, { stdio: "inherit", windowsHide: true });
	if (result.error) {
		console.error(`ensure-electron: could not start ${file}: ${result.error.message}`);
	}
	return result.status ?? 1;
}

function runInherit(file, args) {
	const result = spawnSync(file, args, { stdio: "inherit", windowsHide: true });
	if (result.error) {
		console.error(`ensure-electron: could not start ${file}: ${result.error.message}`);
	}
	if (result.signal) {
		console.error(`ensure-electron: ${file} was terminated by signal ${result.signal}`);
	}
	return result.status ?? 1;
}

function readTextOrNull(path) {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return null;
	}
}

/** Real filesystem and process dependencies; tests override any of them. */
export function createDeps(overrides = {}) {
	const platform = overrides.platform ?? process.platform;
	const env = overrides.env ?? process.env;
	const base = {
		platform,
		arch: process.arch,
		env,
		electronDir: ELECTRON_DIR,
		cacheRoot: defaultCacheRoot(platform, env, homedir()),
		installScript: INSTALL_SCRIPT,
		nodeExecutable: process.execPath,
		exists: existsSync,
		readText: readTextOrNull,
		writeText: (path, text) => writeFileSync(path, text),
		listDir: (path) => {
			try {
				return readdirSync(path);
			} catch {
				return [];
			}
		},
		sha256: (path) => {
			try {
				return createHash("sha256").update(readFileSync(path)).digest("hex");
			} catch {
				return null;
			}
		},
		mkdir: (path) => mkdirSync(path, { recursive: true }),
		rename: (from, to) => renameSync(from, to),
		extract: extractZip,
		runInstall: runInherit,
		log: (message) => console.log(message),
		error: (message) => console.error(message),
	};
	return { ...base, ...overrides };
}

const isDirectRun = pathToFileURL(process.argv[1] ?? "").href === import.meta.url;
if (isDirectRun) {
	process.exitCode = runEnsureElectron(createDeps());
}
