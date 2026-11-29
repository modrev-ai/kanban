import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// ensure-electron is an `.mjs` whose logic takes injected dependencies. These
// tests use real temp folders for the Electron install and a fake extractor, so
// they never download, extract a real zip, or touch the developer's cache.
import { createDeps, runEnsureElectron } from "../scripts/ensure-electron.mjs";

const VERSION = "41.5.0";
const ZIP_NAME = `electron-v${VERSION}-win32-x64.zip`;
const ZIP_BYTES = Buffer.from("fake electron zip");
const ZIP_SHA256 = createHash("sha256").update(ZIP_BYTES).digest("hex");

let root: string;
let electronDir: string;
let cacheRoot: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "ensure-electron-test-"));
	electronDir = join(root, "electron");
	cacheRoot = join(root, "cache");
	mkdirSync(electronDir, { recursive: true });
	writeFileSync(join(electronDir, "package.json"), JSON.stringify({ version: VERSION }));
	writeFileSync(join(electronDir, "checksums.json"), JSON.stringify({ [ZIP_NAME]: ZIP_SHA256 }));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

function writeCachedZip(bytes: Buffer = ZIP_BYTES): void {
	mkdirSync(join(cacheRoot, "abc"), { recursive: true });
	writeFileSync(join(cacheRoot, "abc", ZIP_NAME), bytes);
}

function writeCompleteInstall(): void {
	mkdirSync(join(electronDir, "dist"), { recursive: true });
	writeFileSync(join(electronDir, "dist", "electron.exe"), "exe");
	writeFileSync(join(electronDir, "dist", "version"), VERSION);
	writeFileSync(join(electronDir, "path.txt"), "electron.exe");
}

function makeDeps(
	overrides: Parameters<typeof createDeps>[0] = {},
): { deps: ReturnType<typeof createDeps>; logs: string[]; errors: string[]; extracted: string[] } {
	const logs: string[] = [];
	const errors: string[] = [];
	const extracted: string[] = [];
	const deps = createDeps({
		platform: "win32",
		arch: "x64",
		env: {},
		electronDir,
		cacheRoot,
		installScript: join(electronDir, "install.js"),
		nodeExecutable: "node-exe",
		extract: (zipPath: string, destDir: string) => {
			extracted.push(zipPath);
			writeFileSync(join(destDir, "electron.exe"), "exe");
			writeFileSync(join(destDir, "version"), VERSION);
			return 0;
		},
		runInstall: () => 0,
		log: (message: string) => logs.push(message),
		error: (message: string) => errors.push(message),
		...overrides,
	});
	return { deps, logs, errors, extracted };
}

describe("ensure-electron", () => {
	it("skips cleanly when ELECTRON_SKIP_BINARY_DOWNLOAD is set", () => {
		const { deps, extracted } = makeDeps({ env: { ELECTRON_SKIP_BINARY_DOWNLOAD: "1" } });
		expect(runEnsureElectron(deps)).toBe(0);
		expect(extracted).toEqual([]);
	});

	it("leaves a complete install alone", () => {
		writeCompleteInstall();
		const { deps, extracted } = makeDeps();
		expect(runEnsureElectron(deps)).toBe(0);
		expect(extracted).toEqual([]);
	});

	it("completes an incomplete install from the verified cached zip", () => {
		writeCachedZip();
		mkdirSync(join(electronDir, "dist", "locales"), { recursive: true });
		writeFileSync(join(electronDir, "dist", "locales", "sv.pak"), "partial");
		const { deps, extracted } = makeDeps();
		expect(runEnsureElectron(deps)).toBe(0);
		expect(extracted).toEqual([join(cacheRoot, "abc", ZIP_NAME)]);
		expect(existsSync(join(electronDir, "dist", "electron.exe"))).toBe(true);
		expect(readFileSync(join(electronDir, "path.txt"), "utf8")).toBe("electron.exe");
	});

	it("refuses a cached zip whose sha256 does not match and does not extract it", () => {
		writeCachedZip(Buffer.from("tampered"));
		const { deps, extracted, errors } = makeDeps();
		expect(runEnsureElectron(deps)).toBe(1);
		expect(extracted).toEqual([]);
		expect(errors.join("\n")).toContain("does not match checksums.json");
	});

	it("exits 1 with a message when the extraction leaves the install incomplete", () => {
		writeCachedZip();
		const { deps, errors } = makeDeps({ extract: () => 0 });
		expect(runEnsureElectron(deps)).toBe(1);
		expect(errors.join("\n")).toContain("still incomplete after repair");
	});

	it("exits 1 when there is no cached zip even after install.js runs", () => {
		const { deps, errors } = makeDeps({ runInstall: () => 0 });
		expect(runEnsureElectron(deps)).toBe(1);
		expect(errors.join("\n")).toContain("still not in the Electron cache");
	});
});
