import {createHash} from "node:crypto";
import {mkdir, writeFile} from "node:fs/promises";
import {dirname, isAbsolute, posix, relative, resolve} from "node:path";
import {build} from "esbuild";

const commonBuildOptions = {
  bundle: true,
  format: "esm",
  legalComments: "none",
  logLevel: "silent",
  minify: true,
  platform: "browser",
  sourcemap: false,
  target: "es2022",
  treeShaking: true,
  write: false,
};

export async function buildProviderClient(input) {
  if (!isAbsolute(input.entryPoint) || !isAbsolute(input.outfile) ||
    !input.outfile.endsWith("/client.mjs") && !input.outfile.endsWith("\\client.mjs")) {
    throw new Error("PROVIDER_CLIENT_BUILD_INVALID");
  }
  const outdir = dirname(input.outfile);
  await mkdir(outdir, {recursive: true});
  const pass1 = await build({
    ...commonBuildOptions,
    absWorkingDir: process.cwd(),
    chunkNames: "chunks/[name]-[hash]",
    define: {
      __RETROM_PROVIDER_VERSION__: JSON.stringify(input.providerVersion ?? "0.0.0-dev"),
      __RETROM_PROVIDER_ASSET_INDEX__: JSON.stringify(input.assetIndex),
      __RETROM_PFB_CORE_INPUTS__: JSON.stringify(input.pfbCoreInputs ?? {}),
      process: "{}",
      "process.cwd": "String",
      "process.platform": '"browser"',
    },
    entryNames: "client",
    entryPoints: [input.entryPoint],
    metafile: true,
    outExtension: {".js": ".mjs"},
    outdir,
    splitting: true,
  });
  const normalized = normalizePass1(pass1, outdir);
  const emitted = await maybeConsolidate(normalized);
  await writeOutputs(outdir, emitted);
  const outputFiles = [...emitted.keys()].sort();
  const chunkFiles = outputFiles.filter((filePath) => filePath !== "client.mjs");
  const validOutputs = outputFiles.includes("client.mjs") &&
    chunkFiles.every((filePath) => /^chunks\/[A-Za-z0-9._-]+\.mjs$/u.test(filePath));
  if (!validOutputs) {
    throw new Error("PROVIDER_CLIENT_BUILD_INVALID");
  }
  return {externalImports: [], outfile: input.outfile, outputFiles, chunkFiles, outputCount: outputFiles.length};
}

function normalizePass1(result, outdir) {
  const relFromMeta = (filePath) => relative(outdir, resolve(process.cwd(), filePath)).replaceAll("\\", "/");
  const meta = new Map();
  const externalImports = [];
  for (const [filePath, output] of Object.entries(result.metafile.outputs)) {
    const rel = relFromMeta(filePath);
    const imports = output.imports.map((entry) => {
      if (entry.external) {externalImports.push(entry.path);}
      return {kind: entry.kind, external: Boolean(entry.external), path: entry.external ? entry.path : relFromMeta(entry.path)};
    });
    meta.set(rel, {exports: [...output.exports].sort(), imports});
  }
  const files = new Map();
  for (const file of result.outputFiles) {
    files.set(relative(outdir, file.path).replaceAll("\\", "/"), file.contents);
  }
  const outputFiles = [...files.keys()].sort();
  const chunkFiles = outputFiles.filter((filePath) => filePath !== "client.mjs");
  const valid = outputFiles.includes("client.mjs") &&
    chunkFiles.every((filePath) => /^chunks\/[A-Za-z0-9._-]+\.mjs$/u.test(filePath));
  if (!valid || externalImports.length !== 0) {
    throw new Error("PROVIDER_CLIENT_BUILD_INVALID");
  }
  return {files, meta};
}

function analyzeGraph(meta) {
  const staticSet = new Set();
  const queue = [];
  for (const entry of meta.get("client.mjs").imports) {
    if (entry.kind === "import-statement" && !staticSet.has(entry.path)) {
      staticSet.add(entry.path);
      queue.push(entry.path);
    }
  }
  while (queue.length > 0) {
    const current = queue.shift();
    for (const entry of meta.get(current).imports) {
      if (entry.kind === "import-statement" && !staticSet.has(entry.path)) {
        staticSet.add(entry.path);
        queue.push(entry.path);
      }
    }
  }
  const dynFromEntry = [...new Set(
    meta.get("client.mjs").imports.filter((entry) => entry.kind === "dynamic-import").map((entry) => entry.path),
  )].sort();
  const dynSet = new Set(dynFromEntry);
  const hasNestedDyn = (roots, excludeRoot) => {
    const seen = new Set(roots);
    const pending = [...roots];
    while (pending.length > 0) {
      const current = pending.shift();
      for (const entry of meta.get(current).imports) {
        if (entry.kind === "dynamic-import") {return true;}
        if (entry.kind === "import-statement") {
          if (excludeRoot && dynSet.has(entry.path) && entry.path !== current) {return true;}
          if (!staticSet.has(entry.path) && !seen.has(entry.path)) {seen.add(entry.path); pending.push(entry.path);}
        }
      }
    }
    return false;
  };
  const dynFromStatic = [...staticSet].some((rel) => meta.get(rel).imports.some((entry) => entry.kind === "dynamic-import"));
  const dynInvalid = dynFromStatic || dynFromEntry.some((rel) => hasNestedDyn([rel], true));
  const nonStaticNonDyn = [...meta.keys()].filter((rel) => rel !== "client.mjs" && !staticSet.has(rel) && !dynSet.has(rel));
  return {staticSet, dynFromEntry, nonStaticNonDyn, dynInvalid};
}

async function maybeConsolidate({files, meta}) {
  const {staticSet, dynFromEntry, nonStaticNonDyn, dynInvalid} = analyzeGraph(meta);
  if (dynInvalid || (staticSet.size <= 1 && nonStaticNonDyn.length === 0)) {
    return files;
  }
  const staticChunks = [...staticSet].sort();
  const sharedExports = new Map();
  const out = new Map();
  let sharedName = null;
  let sharedRel = null;
  if (staticChunks.length > 0) {
    const sharedLines = [];
    for (let i = 0; i < staticChunks.length; i++) {
      const rel = staticChunks[i];
      const exportsList = meta.get(rel).exports;
      const mapping = exportsList.map((name, j) => [name, `_s${i}_${j}`]);
      sharedExports.set(rel, mapping);
      if (mapping.length === 0) {
        sharedLines.push(`import ${JSON.stringify(rel)};`);
      } else {
        const specifiers = mapping.map(([orig, alias]) => `${orig} as ${alias}`).join(",");
        sharedLines.push(`export {${specifiers}} from ${JSON.stringify(rel)};`);
      }
    }
    const sharedBytes = await bundleVirtualEntry({
      contents: sharedLines.join("\n"),
      files,
      staticSet: new Set(),
      sharedExports,
      sharedSpecifier: null,
      dynMap: null,
    });
    sharedName = `shared-${hashBytes(sharedBytes)}.mjs`;
    sharedRel = `chunks/${sharedName}`;
    out.set(sharedRel, sharedBytes);
  }
  const dynMap = new Map();
  const dynResults = await Promise.all(dynFromEntry.map(async (rel) => {
    const bytes = await bundleVirtualPath({
      entryPath: rel,
      files,
      staticSet,
      sharedExports,
      sharedSpecifier: sharedName ? `./${sharedName}` : null,
      dynMap: null,
    });
    const prefix = rel.replace(/-[A-Za-z0-9_]+\.mjs$/u, "");
    return {rel, newRel: `${prefix}-${hashBytes(bytes)}.mjs`, bytes};
  }));
  for (const {rel, newRel, bytes} of dynResults) {
    dynMap.set(rel, newRel);
    out.set(newRel, bytes);
  }
  const clientBytes = await bundleVirtualPath({
    entryPath: "client.mjs",
    files,
    staticSet,
    sharedExports,
    sharedSpecifier: sharedRel ? `./${sharedRel}` : null,
    dynMap,
  });
  out.set("client.mjs", clientBytes);
  return out;
}

async function bundleVirtualEntry(options) {
  const result = await build({
    ...commonBuildOptions,
    stdin: {contents: options.contents, resolveDir: "/", sourcefile: "__shared__.mjs", loader: "js"},
    plugins: [virtualPass1Plugin(options)],
  });
  return result.outputFiles[0].contents;
}

async function bundleVirtualPath(options) {
  const result = await build({
    ...commonBuildOptions,
    entryPoints: [options.entryPath],
    plugins: [virtualPass1Plugin(options)],
  });
  return result.outputFiles[0].contents;
}

function virtualPass1Plugin({files, staticSet, sharedExports, sharedSpecifier, dynMap}) {
  const anyPath = /.*/;
  const hubId = "__retrom_shared_hub__";
  return {
    name: "retrom-pass1-consolidate",
    setup(pluginBuild) {
      pluginBuild.onResolve({filter: anyPath}, (args) => {
        if (sharedSpecifier && args.path === sharedSpecifier) {
          return {path: sharedSpecifier, external: true};
        }
        if (args.path === hubId) {
          return {path: hubId, namespace: "shared-hub"};
        }
        const target = resolveVirtualTarget(args.importer, args.path, files);
        if (args.kind === "dynamic-import" && dynMap?.has(target)) {
          return {path: `./${dynMap.get(target)}`, external: true};
        }
        if (staticSet.has(target)) {
          return {path: target, namespace: "shared-shim"};
        }
        if (files.has(target)) {
          return {path: target, namespace: "pass1"};
        }
        throw new Error(`PROVIDER_CLIENT_BUILD_INVALID:${target}`);
      });
      pluginBuild.onLoad({filter: anyPath, namespace: "pass1"}, (args) => ({
        contents: files.get(args.path),
        loader: "js",
      }));
      pluginBuild.onLoad({filter: anyPath, namespace: "shared-hub"}, () => {
        const allAliases = [...sharedExports.values()].flatMap((entries) => entries.map(([, alias]) => alias));
        const contents = allAliases.length === 0
          ? `import ${JSON.stringify(sharedSpecifier)};`
          : `export {${allAliases.join(",")}} from ${JSON.stringify(sharedSpecifier)};`;
        return {contents, loader: "js"};
      });
      pluginBuild.onLoad({filter: anyPath, namespace: "shared-shim"}, (args) => {
        const mapping = sharedExports.get(args.path) ?? [];
        if (mapping.length === 0) {
          return {contents: `import ${JSON.stringify(hubId)};`, loader: "js"};
        }
        const exported = mapping.map(([orig, alias]) => `${alias} as ${orig}`).join(",");
        return {
          contents: `export {${exported}} from ${JSON.stringify(hubId)};`,
          loader: "js",
        };
      });
    },
  };
}

function resolveVirtualTarget(importer, specifier, files) {
  if (!importer || importer === "__shared__.mjs" || files.has(specifier)) {
    return specifier;
  }
  const base = posix.dirname(importer);
  return posix.normalize(base === "." ? specifier : posix.join(base, specifier));
}

function hashBytes(bytes) {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 8);
}

async function writeOutputs(outdir, outputs) {
  const dirs = new Set([outdir]);
  for (const rel of outputs.keys()) {
    dirs.add(dirname(resolve(outdir, rel)));
  }
  await Promise.all([...dirs].map((dir) => mkdir(dir, {recursive: true})));
  await Promise.all([...outputs.entries()].map(([rel, bytes]) => writeFile(resolve(outdir, rel), bytes)));
}
