import {lstat, mkdir, readFile, writeFile} from "node:fs/promises";
import {isAbsolute, join, resolve} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

import {artifactUrl, canonicalJson, compareUtf8, jsonBytes, sha256, validateComponentIndex} from "./component-index.mjs";
import {forkReleaseFiles} from "./emulatorjs-fork-releases.mjs";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const metadataLimit = 4 * 1024 * 1024;
const descriptorFormats = new Set(["emulatorjs-component-v1", "retrom-release-assets-v1",
  "retrom-release-assets-v2", "retrom-release-files-v1"]);

export {descriptorFormat as componentDescriptorFormat};

/** Core release JSON owns byte facts; Provider profiles own only selection and installation layout. */
export function buildComponentReferences({index, sources, catalog, metadataBySource}) {
  validateComponentIndex(index);
  if (canonicalJson(index.inputs) !== canonicalJson({providerSourcesSha256: sha256(canonicalJson(sources)),
    emulatorJsSourceCatalogSha256: sha256(canonicalJson(catalog))})) {invalid("INDEX_STALE");}
  const definitions = componentDescriptorSources({sources, catalog});
  const records = definitions.map(definition => {
    const bytes = metadataBySource.get(artifactUrl({source: definition.source}));
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > metadataLimit) {invalid("METADATA_MISSING", definition.id);}
    const value = JSON.parse(Buffer.from(bytes).toString("utf8")), format = descriptorFormat(value);
    const reference = {id: definition.id, version: definition.source.tag,
      descriptor: {source: definition.source, format, sizeBytes: bytes.length, sha256: sha256(bytes)}};
    if (definition.pin && (definition.pin.sha256 !== reference.descriptor.sha256 ||
      definition.pin.sizeBytes !== bytes.length)) {invalid("METADATA_MISMATCH", definition.id);}
    return {...definition, reference, assets: normalizeComponentDescriptor(reference, value)};
  });
  const artifacts = new Map(index.artifacts.map(artifact => [artifact.id, artifact]));
  const used = new Set(), profilesByProvider = {};
  for (const provider of index.providers) {
    const components = new Map();
    for (const file of provider.files) {
      const artifact = artifacts.get(file.artifactId);
      const candidates = records.filter(record => record.providerId === provider.providerId && sameRelease(record.source, artifact.source) &&
        record.assets.has(artifact.source.asset) && (!record.paths || record.paths.get(artifact.source.asset)?.has(file.path)));
      if (candidates.length !== 1) {invalid("SOURCE_UNMAPPED", file.path);}
      const record = candidates[0], described = record.assets.get(artifact.source.asset);
      if (described.sha256 !== artifact.sha256 || described.sizeBytes !== artifact.sizeBytes ||
        (described.format && artifact.format !== "raw" && described.format !== artifact.format)) {invalid("SOURCE_MISMATCH", file.path);}
      const member = described.members?.get(file.member);
      if ((described.completeMembers && !member) || (member && (member.sha256 !== file.sha256 ||
        member.sizeBytes !== file.sizeBytes))) {invalid("MEMBER_MISMATCH", file.path);}
      used.add(record.id);
      if (!components.has(record.id)) {components.set(record.id, new Map());}
      const assets = components.get(record.id);
      if (!assets.has(artifact.id)) {assets.set(artifact.id, {artifact, files: []});}
      assets.get(artifact.id).files.push(file);
    }
    const profile = {schemaVersion: 1, providerId: provider.providerId, components: [...components].map(([id, assets]) =>
      ({id, assets: [...assets.values()].map(({artifact, files}) => profileAsset(artifact, files, provider.files))
        .sort((a, b) => compareUtf8(a.asset, b.asset))})).sort((a, b) => compareUtf8(a.id, b.id))};
    validateComponentProfiles(profile);
    // Prove every compact rule recovers the already authenticated source/member identity exactly.
    for (const file of provider.files) {
      const actual = resolveProfileFile(profile, file.path), expected = artifacts.get(file.artifactId);
      if (!actual || actual.asset !== expected.source.asset || actual.format !== expected.format || actual.member !== file.member) {
        invalid("PROFILE_MISMATCH", file.path);
      }
    }
    profilesByProvider[provider.providerId] = profile;
  }
  if (used.size !== records.length) {invalid("COMPONENT_UNUSED", records.find(record => !used.has(record.id)).id);}
  return {references: records.map(record => record.reference).sort((a, b) => compareUtf8(a.id, b.id)), profilesByProvider};
}

/** Enumerates only immutable, small, core-owned release descriptions; never binary assets. */
export function componentDescriptorSources({sources, catalog}) {
  if ((sources.developmentInputs ?? []).length || [catalog.developmentCores, catalog.developmentForks, catalog.overrides]
    .some(values => values?.length)) {invalid("DEVELOPMENT_INPUT_FORBIDDEN");}
  const definitions = sources.upstreamReleases.map(release => {
    const asset = release.metadataUrl.split("/").at(-1), source = releaseSource(release, asset);
    if (artifactUrl({source}) !== release.metadataUrl) {invalid("SOURCE_IDENTITY", release.id);}
    return {id: `native-${release.id}`, providerId: "retrom-runtime", source};
  });
  for (const release of [...catalog.releases, ...catalog.components ?? []]) {
    const front = release.archive.name === "emulatorjs.7z";
    const id = front ? "emulatorjs-frontend" : release.id;
    const asset = front ? "retrom-frontend-release.json" : `${id.replace(/^emulatorjs-/u, "retrom-")}-release.json`;
    definitions.push({id, providerId: "emulatorjs", source: releaseSource(release, asset)});
  }
  const forkFiles = forkReleaseFiles(catalog);
  for (const fork of catalog.forks ?? []) {
    const metadata = fork.assets.filter(asset => asset.filename === "rpg-runtime-release.json" || asset.filename.endsWith("-release.json"));
    if (metadata.length !== 1) {invalid("METADATA_SOURCE", fork.runtimeCore);}
    const paths = new Map();
    for (const file of forkFiles.filter(file => file.runtimeCore === fork.runtimeCore)) {
      const path = file.destination.includes("/licenses/") ? `licenses/emulatorjs/${file.destination}` : `assets/${file.destination}`;
      if (!paths.has(file.filename)) {paths.set(file.filename, new Set());}
      paths.get(file.filename).add(path);
    }
    definitions.push({id: `emulatorjs-fork-${fork.runtimeCore}`, providerId: "emulatorjs",
      source: releaseSource(fork, metadata[0].filename), pin: metadata[0], paths});
  }
  const ids = new Set(), locations = new Set();
  for (const definition of definitions) {
    const url = artifactUrl({source: definition.source});
    if (!identifier(definition.id) || ids.has(definition.id) || locations.has(url)) {invalid("SOURCE_COLLISION", definition.id);}
    ids.add(definition.id); locations.add(url);
  }
  return definitions.sort((a, b) => compareUtf8(a.id, b.id));
}

/** Decode the few historical release JSON shapes without inventing replacement core releases. */
export function normalizeComponentDescriptor(reference, value) {
  const {source, format, sizeBytes, sha256: digest} = reference.descriptor;
  const assets = new Map();
  if (!descriptorFormats.has(format) || format !== descriptorFormat(value)) {invalid("METADATA_FORMAT", reference.id);}
  function add(record, nameKey = "filename", hashKey = "sha256", extra = {}) {
    const name = record?.[nameKey], normalized = {sizeBytes: record?.sizeBytes, sha256: record?.[hashKey], ...extra};
    if (!safePath(name) || name.includes("/") || !positive(normalized.sizeBytes) || !hexDigest(normalized.sha256)) {
      invalid("METADATA_ASSET", reference.id);
    }
    const previous = assets.get(name);
    if (previous && (previous.sizeBytes !== normalized.sizeBytes || previous.sha256 !== normalized.sha256)) {
      invalid("METADATA_ASSET_COLLISION", name);
    }
    assets.set(name, {...previous, ...normalized});
  }
  if (format === "emulatorjs-component-v1") {
    if (value.schemaVersion !== 1 || value.id !== reference.id || value.archive?.format !== "7z" ||
      !Array.isArray(value.files) || !value.files.length) {invalid("METADATA_IDENTITY", reference.id);}
    const members = memberTable(value.files, "path", "sha256");
    add(value.archive, "name", "sha256", {format: "7z", members, completeMembers: true});
  } else {
    if (value.repository !== source.repository || value.tag !== source.tag || value.commit !== source.commit) {
      invalid("METADATA_IDENTITY", reference.id);
    }
    if (format === "retrom-release-assets-v2") {
      if (value.schemaVersion !== 2 || value.artifact?.format !== "zip" || !Array.isArray(value.assets)) {invalid("METADATA_FORMAT");}
      const prefix = value.artifact.rootDirectory ? `${value.artifact.rootDirectory}/` : "";
      if (prefix && !safePath(value.artifact.rootDirectory)) {invalid("METADATA_ASSET");}
      add(value.artifact, "filename", "observedSha256", {format: "zip",
        members: memberTable(value.assets.map(file => ({...file, filename: `${prefix}${file.filename}`})), "filename", "observedSha256")});
    } else if (format === "retrom-release-assets-v1") {
      for (const record of value.assets) {add(record, "filename", "observedSha256");}
    } else {
      for (const record of [...value.files, ...value.sourceFiles ?? []]) {add(record);}
      if (value.sourceArchive) {add(value.sourceArchive);}
      if (value.archive) {
        const members = Array.isArray(value.archive.files) ? new Set(value.archive.files) : null;
        const inventory = memberTable(value.files.filter(file => members?.has(file.filename)), "filename", "sha256");
        add(value.archive, "filename", "sha256", {format: value.archive.format, members: inventory});
      }
    }
  }
  // The release description cannot contain its own digest, but it may also be an installed report.
  add({filename: source.asset, sizeBytes, sha256: digest});
  return assets;
}

/** Profiles contain no byte inventory and select each final path at most once. */
export function validateComponentProfiles(profile) {
  const fail = () => {throw new Error("COMPONENT_PROFILE_INVALID");};
  exact(profile, ["components", "providerId", "schemaVersion"], fail);
  if (profile.schemaVersion !== 1 || !["emulatorjs", "retrom-runtime"].includes(profile.providerId) ||
    !Array.isArray(profile.components) || !profile.components.length) {fail();}
  const ids = new Set(), selections = [];
  for (const component of profile.components) {
    exact(component, ["assets", "id"], fail);
    if (!identifier(component.id) || ids.has(component.id) || !Array.isArray(component.assets) || !component.assets.length) {fail();}
    ids.add(component.id);
    const names = new Set();
    for (const asset of component.assets) {
      if (!safePath(asset?.asset) || asset.asset.includes("/") || names.has(asset.asset)) {fail();}
      names.add(asset.asset);
      if (asset.format === "raw") {
        exact(asset, ["asset", "format", "path"], fail);
        if (!finalPath(asset.path)) {fail();}
        selections.push({path: asset.path});
      } else {
        exact(asset, ["asset", "format", "mounts"], fail);
        if (!["zip", "7z", "tar.gz"].includes(asset.format) || !Array.isArray(asset.mounts) || !asset.mounts.length) {fail();}
        for (const mount of asset.mounts) {
          if (!mount || typeof mount !== "object" || Array.isArray(mount)) {fail();}
          if (Object.hasOwn(mount, "member")) {
            exact(mount, ["member", "path"], fail);
            if (!safePath(mount.member) || !finalPath(mount.path)) {fail();}
          } else {
            exact(mount, ["memberPrefix", "pathPrefix"], fail);
            if (!safePrefix(mount.memberPrefix) || !safePrefix(mount.pathPrefix) ||
              (mount.pathPrefix && !finalPath(`${mount.pathPrefix}/file`))) {fail();}
          }
          selections.push(mount);
        }
      }
    }
  }
  selections.sort((a, b) => compareUtf8(a.path ?? prefixStart(a.pathPrefix), b.path ?? prefixStart(b.pathPrefix)));
  for (let i = 1; i < selections.length; i++) {if (overlap(selections[i - 1], selections[i])) {fail();}}
  return profile;
}

/** Resolve from authenticated Provider integrity paths, never by extracting an unbounded archive tree. */
export function resolveProfileFile(profile, path) {
  validateComponentProfiles(profile);
  if (!safePath(path)) {throw new Error("COMPONENT_PROFILE_INVALID");}
  let result = null;
  for (const component of profile.components) {
    for (const asset of component.assets) {
      const matches = asset.format === "raw" ? (asset.path === path ? [null] : []) : asset.mounts.flatMap(mount => {
        if (Object.hasOwn(mount, "member")) {return mount.path === path ? [mount.member] : [];}
        if (!underPrefix(path, mount.pathPrefix)) {return [];}
        const member = prefixStart(mount.memberPrefix) + path.slice(prefixStart(mount.pathPrefix).length);
        if (!safePath(member)) {throw new Error("COMPONENT_PROFILE_INVALID");}
        return [member];
      });
      for (const member of matches) {
        if (result) {throw new Error("COMPONENT_PROFILE_INVALID");}
        result = {componentId: component.id, asset: asset.asset, format: asset.format, member};
      }
    }
  }
  return result;
}

/** Offline reads authenticate the original JSON bytes, including whitespace and trailing newline. */
export async function loadComponentMetadata({repositoryRoot, references}) {
  if (!isAbsolute(repositoryRoot) || !Array.isArray(references) || !references.length) {invalid("METADATA_INPUT");}
  const metadata = new Map();
  for (const reference of references) {
    const descriptor = reference.descriptor;
    if (!descriptor || !descriptorFormats.has(descriptor.format) || !hexDigest(descriptor.sha256) ||
      !positive(descriptor.sizeBytes) || descriptor.sizeBytes > metadataLimit) {invalid("METADATA_INPUT");}
    const path = join(repositoryRoot, "components/metadata", `${descriptor.sha256}.json`);
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== descriptor.sizeBytes) {invalid("METADATA_MISMATCH", reference.id);}
    const bytes = await readFile(path);
    if (sha256(bytes) !== descriptor.sha256) {invalid("METADATA_MISMATCH", reference.id);}
    const url = artifactUrl(descriptor);
    if (metadata.has(url)) {invalid("SOURCE_COLLISION", reference.id);}
    metadata.set(url, bytes);
  }
  return metadata;
}

/** Shared offline entry for publishing and full Provider/candidate construction. */
export async function loadComponentReferenceBuild({repositoryRoot: root, index, sources, catalog}) {
  const inputs = await readInputs(root, {index, sources, catalog});
  const refs = JSON.parse(await readFile(join(root, "components/refs.json"), "utf8"));
  exact(refs, ["components", "schemaVersion"], () => invalid("REFERENCES_INVALID"));
  if (refs.schemaVersion !== 1) {invalid("REFERENCES_INVALID");}
  const metadataBySource = await loadComponentMetadata({repositoryRoot: root, references: refs.components});
  const result = buildComponentReferences({...inputs, metadataBySource});
  if (canonicalJson(result.references) !== canonicalJson(refs.components)) {invalid("REFERENCES_STALE");}
  return result;
}

/** Explicit dependency updates fetch only changed release JSON; normal publishing stays offline. */
export async function captureComponentMetadata({repositoryRoot: root, sources, catalog, download = fetchMetadata}) {
  let previous = [];
  try {
    const saved = JSON.parse(await readFile(join(root, "components/refs.json"), "utf8"));
    exact(saved, ["components", "schemaVersion"], () => invalid("REFERENCES_INVALID"));
    if (saved.schemaVersion !== 1 || !Array.isArray(saved.components)) {invalid("REFERENCES_INVALID");}
    previous = saved.components;
  } catch (error) {if (error.code !== "ENOENT") {throw error;}}
  const definitions = componentDescriptorSources({sources, catalog});
  const unchanged = previous.filter(reference => definitions.some(definition =>
    definition.id === reference.id && canonicalJson(definition.source) === canonicalJson(reference.descriptor.source)));
  const metadata = unchanged.length ? await loadComponentMetadata({repositoryRoot: root, references: unchanged}) : new Map();
  for (const definition of definitions) {
    const url = artifactUrl({source: definition.source});
    if (!metadata.has(url)) {metadata.set(url, await download(definition.source));}
  }
  return metadata;
}

function profileAsset(artifact, files, allFiles) {
  const asset = artifact.source.asset;
  if (artifact.format === "raw") {
    if (files.length !== 1) {invalid("RAW_PATH_AMBIGUOUS", asset);}
    return {asset, format: "raw", path: files[0].path};
  }
  const groups = new Map(), exacts = [];
  for (const file of files) {
    const member = file.member.split("/"), path = file.path.split("/");
    let common = 0;
    while (common < Math.min(member.length, path.length) && member.at(-1 - common) === path.at(-1 - common)) {common++;}
    let selected;
    for (let keep = common; keep > 0; keep--) {
      const mount = {memberPrefix: prefix(member.slice(0, member.length - keep)), pathPrefix: prefix(path.slice(0, path.length - keep))};
      if (mount.pathPrefix && allFiles.every(other => !underPrefix(other.path, mount.pathPrefix) ||
        (other.artifactId === artifact.id && other.member === prefixStart(mount.memberPrefix) + other.path.slice(prefixStart(mount.pathPrefix).length)))) {
        selected = mount; break;
      }
    }
    if (!selected) {exacts.push({member: file.member, path: file.path}); continue;}
    const key = canonicalJson(selected);
    if (!groups.has(key)) {groups.set(key, {mount: selected, files: []});}
    groups.get(key).files.push(file);
  }
  const mounts = [...exacts];
  for (const {mount, files} of groups.values()) {
    mounts.push(...(files.length > 1 ? [mount] : [{member: files[0].member, path: files[0].path}]));
  }
  mounts.sort((a, b) => compareUtf8(a.path ?? a.pathPrefix, b.path ?? b.pathPrefix));
  return {asset, format: artifact.format, mounts};
}

function descriptorFormat(value) {
  if (value.schemaVersion === 1 && typeof value.id === "string" && value.archive?.name) {return "emulatorjs-component-v1";}
  if (value.schemaVersion === 1 && Array.isArray(value.assets)) {return "retrom-release-assets-v1";}
  if (value.schemaVersion === 2 && Array.isArray(value.assets) && value.artifact) {return "retrom-release-assets-v2";}
  if (value.schemaVersion === 1 && Array.isArray(value.files)) {return "retrom-release-files-v1";}
  invalid("METADATA_FORMAT");
}
function memberTable(files, nameKey, hashKey) {
  const members = new Map();
  for (const file of files) {
    const name = file?.[nameKey];
    if (!safePath(name) || members.has(name) || !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 0 ||
      !hexDigest(file[hashKey])) {invalid("METADATA_MEMBER");}
    members.set(name, {sizeBytes: file.sizeBytes, sha256: file[hashKey]});
  }
  return members;
}
function releaseSource(release, asset) {
  return {kind: "github-release", repository: release.repository, tag: release.tag, commit: release.commit, asset};
}
function sameRelease(a, b) {return b.kind === "github-release" && a.repository === b.repository && a.tag === b.tag && a.commit === b.commit;}
function overlap(a, b) {
  if (a.path && b.path) {return a.path === b.path;}
  if (a.path) {return underPrefix(a.path, b.pathPrefix);}
  if (b.path) {return underPrefix(b.path, a.pathPrefix);}
  return a.pathPrefix === b.pathPrefix || underPrefix(a.pathPrefix, b.pathPrefix) || underPrefix(b.pathPrefix, a.pathPrefix);
}
function exact(value, keys, fail) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    Object.keys(value).sort().join("\0") !== keys.sort().join("\0")) {fail();}
}
function safePath(value) {
  return typeof value === "string" && value.length > 0 && !/[\\:?#]/u.test(value) &&
    value.split("/").every(part => part && part !== "." && part !== "..") &&
    [...value].every(character => character.codePointAt(0) > 31 && character.codePointAt(0) !== 127);
}
function safePrefix(value) {return value === "" || safePath(value);}
function finalPath(path) {return safePath(path) && (path.startsWith("assets/") || path.startsWith("licenses/"));}
function identifier(value) {return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(value);}
function positive(value) {return Number.isSafeInteger(value) && value > 0;}
function hexDigest(value) {return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);}
function prefix(parts) {return parts.join("/");}
function prefixStart(value) {return value ? `${value}/` : "";}
function underPrefix(path, value) {return path.startsWith(prefixStart(value));}
function invalid(code, detail) {throw new Error(`COMPONENT_${code}${detail ? `:${detail}` : ""}`);}

async function readInputs(root, {index, sources, catalog} = {}) {
  if (!isAbsolute(root)) {invalid("INPUT_ROOT");}
  return {index: index ?? JSON.parse(await readFile(join(root, "components/lock.json"), "utf8")),
    sources: sources ?? JSON.parse(await readFile(join(root, "provider-sources.json"), "utf8")),
    catalog: catalog ?? (await import(pathToFileURL(join(root, "dist/providers/emulatorjs/source-catalog.js")))).emulatorJsSourceCatalog};
}
async function fetchMetadata(source) {
  const response = await fetch(artifactUrl({source}), {signal: globalThis.AbortSignal.timeout(60_000)});
  if (!response.ok || Number(response.headers.get("content-length")) > metadataLimit) {invalid("METADATA_DOWNLOAD", source.asset);}
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > metadataLimit) {invalid("METADATA_TOO_LARGE", source.asset);}
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function cli() {
  const action = process.argv[2];
  if (action === "check") {
    const result = await loadComponentReferenceBuild({repositoryRoot});
    console.log(`component-references-check: ${result.references.length} immutable core descriptions; profiles equal verified index`);
  } else if (action === "update") {
    const inputs = await readInputs(repositoryRoot);
    const metadataBySource = await captureComponentMetadata({repositoryRoot, ...inputs});
    const result = buildComponentReferences({...inputs, metadataBySource});
    await mkdir(join(repositoryRoot, "components/metadata"), {recursive: true});
    for (const reference of result.references) {
      await writeFile(join(repositoryRoot, "components/metadata", `${reference.descriptor.sha256}.json`),
        metadataBySource.get(artifactUrl(reference.descriptor)));
    }
    await writeFile(join(repositoryRoot, "components/refs.json"), jsonBytes({schemaVersion: 1, components: result.references}));
    console.log(`component-references-update: ${result.references.length} small JSON descriptions; no core binaries downloaded`);
  } else {invalid("REFERENCE_ACTION_REQUIRED");}
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {await cli();}
