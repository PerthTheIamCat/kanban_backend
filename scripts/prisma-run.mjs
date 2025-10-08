#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, lstatSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";

function findWorkspaceRoot(startDir) {
  let current = resolve(startDir);
  while (true) {
    const pkgPath = join(current, "package.json");
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
        if (pkg.workspaces) {
          return current;
        }
      } catch {
        // ignore parse errors and continue walking up
      }
    }

    const parent = dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function ensurePrismaSymlink(serviceDir, workspaceRoot) {
  const rootClientDir = join(workspaceRoot, "node_modules", "@prisma", "client");
  if (!existsSync(rootClientDir)) {
    throw new Error(
      `Cannot locate ${rootClientDir}. Run "npm install" at the workspace root before invoking Prisma commands.`,
    );
  }

  const localNodeModules = join(serviceDir, "node_modules");
  if (!existsSync(localNodeModules)) {
    mkdirSync(localNodeModules, { recursive: true });
  }

  const localPrismaDir = join(localNodeModules, "@prisma");
  if (!existsSync(localPrismaDir)) {
    mkdirSync(localPrismaDir, { recursive: true });
  }

  const linkPath = join(localPrismaDir, "client");
  if (existsSync(linkPath)) {
    try {
      const stat = lstatSync(linkPath);
      if (stat.isSymbolicLink()) {
        return;
      }
      // If it's a directory, assume the user installed a local copy and leave it untouched.
      return;
    } catch {
      // fall through to attempt to recreate the link
    }
  }

  const type = process.platform === "win32" ? "junction" : "dir";
  symlinkSync(rootClientDir, linkPath, type);
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.error("Usage: node ../../scripts/prisma-run.mjs <command> [...args]");
    process.exit(1);
  }

  const serviceDir = process.cwd();
  const workspaceRoot = findWorkspaceRoot(serviceDir);
  if (!workspaceRoot) {
    console.error("Unable to determine workspace root with a package.json that declares workspaces.");
    process.exit(1);
  }

  try {
    ensurePrismaSymlink(serviceDir, workspaceRoot);
  } catch (error) {
    console.error(String(error));
    process.exit(1);
  }

  const env = {
    ...process.env,
    PRISMA_GENERATE_SKIP_AUTOINSTALL: "1",
  };

  const result = spawnSync("npx", ["prisma", ...args], {
    cwd: serviceDir,
    env,
    stdio: "inherit",
  });

  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

main();
