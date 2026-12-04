import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {artifactUrl, sha256} from "./component-index.mjs";
import {componentDescriptorFormat, loadComponentMetadata, normalizeComponentDescriptor} from "./component-references.mjs";

/** Download cache facts are independent of the installed-file lock, including during a dependency update. */
export async function loadProviderDownloadPins({repositoryRoot, sources, metadataBySource}) {
  const pins = new Map(), releases = sources.upstreamReleases;
  for (const release of releases) {
    for (const asset of release.assets) {
      if (asset.url && asset.sha256 && asset.sizeBytes) {add(asset.url, asset);}
    }
    if (release.archive?.sha256 && release.archive.sizeBytes) {
      add(release.archive.url ?? `${release.repository}/releases/download/${release.tag}/${release.archive.filename}`, release.archive);
    }
  }
  const urls = new Set(releases.map(release => release.metadataUrl));
  let references;
  if (metadataBySource === undefined) {
    references = await snapshotReferences(repositoryRoot, urls);
    metadataBySource = references.length ? await loadComponentMetadata({repositoryRoot, references}) : new Map();
  } else {
    if (!(metadataBySource instanceof Map)) {throw new Error("PROVIDER_DOWNLOAD_METADATA_INVALID");}
    references = releases.flatMap(release => {
      const bytes = metadataBySource.get(release.metadataUrl);
      if (bytes === undefined) {return [];}
      if (!(bytes instanceof Uint8Array)) {throw new Error("PROVIDER_DOWNLOAD_METADATA_INVALID");}
      const source = {kind: "github-release", repository: release.repository, tag: release.tag,
        commit: release.commit, asset: release.metadataUrl.split("/").at(-1)};
      if (artifactUrl({source}) !== release.metadataUrl) {throw new Error("PROVIDER_DOWNLOAD_METADATA_IDENTITY");}
      return [{id: `native-${release.id}`, version: release.tag, descriptor: {source,
        format: componentDescriptorFormat(JSON.parse(Buffer.from(bytes).toString("utf8"))),
        sizeBytes: bytes.length, sha256: sha256(bytes)}}];
    });
  }
  for (const reference of references) {
    const bytes = metadataBySource.get(artifactUrl(reference.descriptor));
    const assets = normalizeComponentDescriptor(reference, JSON.parse(Buffer.from(bytes).toString("utf8")));
    for (const [asset, pin] of assets) {
      add(artifactUrl({source: {...reference.descriptor.source, asset}}), pin);
    }
  }
  return pins;

  function add(url, pin) {
    const existing = pins.get(url), next = {sizeBytes: pin.sizeBytes, sha256: pin.sha256};
    if (existing && (existing.sha256 !== next.sha256 || existing.sizeBytes !== next.sizeBytes)) {
      throw new Error(`PROVIDER_DOWNLOAD_PIN_CONFLICT:${url}`);
    }
    pins.set(url, next);
  }
}

async function snapshotReferences(root, urls) {
  let refs;
  try {refs = JSON.parse(await readFile(join(root, "components/refs.json"), "utf8"));}
  catch (error) {if (error?.code === "ENOENT") {return [];} throw error;}
  if (refs.schemaVersion !== 1 || !Array.isArray(refs.components)) {throw new Error("PROVIDER_DOWNLOAD_REFERENCES_INVALID");}
  return refs.components.filter(reference => urls.has(artifactUrl(reference.descriptor)));
}
