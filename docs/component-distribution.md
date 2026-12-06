# 组件索引与核心描述引用

runtime Release 只交付 `runtime-inputs.json`、host tool 和两个 Provider 自有包。安装清单引用核心仓库已经发布的产物 JSON，固定版本、来源、JSON 大小和 SHA-256；核心的下载资产由该 JSON 提供。runtime 升级不重新发布核心 JSON 或核心二进制。只修改一个核心时，发布该核心的新产物并更新对应引用，其余组件保留原 tag。

新的安装清单使用 `schemaVersion: 3`。Provider Module、Provider manifest、integrity 和 checkpoint 继续使用现有契约。此前正式发布的 V1 分块输入与 V2 展开清单仍有读取路径；新的 runtime Release 只生成引用式清单。

## 三层事实

| 层 | 内容与归属 |
| --- | --- |
| 核心产物 JSON | 核心仓库维护的既有 Release 资产，声明实际下载资产及摘要；EmulatorJS 组件 JSON 还声明归档成员事实。原始 JSON 不改写、不因 runtime 升级重发 |
| runtime 安装清单 | 组件 ID、版本及核心 JSON 的不可移动来源、格式、大小、摘要；两个 Provider 的身份、自有包和使用的组件 ID |
| Provider 自有文件 | `component-profiles.json` 选择资产及安装位置，`integrity.json` 保存完整最终文件的路径、大小、摘要和媒体类型 |

核心 JSON 决定下载什么字节，profile 决定这些资产安装到哪里，integrity 决定安装结果必须是什么。profile 不再复制成员大小或摘要。实际写入的每个文件都必须匹配 integrity，不能仅凭归档摘要或挂载规则接受文件。

## 仓库中的离线元数据

普通发行从以下已提交文件构建，不联网读取核心：

- `components/lock.json` 保留经过完整物化核验的内部组件索引，`schemaVersion: 1`。`inputs` 绑定 `provider-sources.json` 和 EmulatorJS source catalog 的规范 JSON 摘要；`artifacts` 和两个 `providers[].files` 记录被选中的资产及最终文件事实。这是构建完整 integrity 与验证等值的内部输入，不直接成为新的公开安装清单。
- `components/refs.json` 为 `{schemaVersion: 1, components: [...]}`，固定实际使用的核心产物 JSON 引用。
- `components/metadata/<sha256>.json` 保存对应核心 JSON 的原始字节。文件名和引用摘要必须相同，并核对大小、repository、tag、commit 及资产 pin，不能重新排版后沿用原摘要。

索引文件条目为 `{path, artifactId, member, sizeBytes, sha256, mediaType}`。第三方最终路径只允许位于 `assets/` 或 `licenses/`。索引只保留完整 Provider 确实安装的成员，不能把未使用的核心、工具或整个前端归档自动纳入安装。runtime 自有 bridge、ContentIO、client、声明、fingerprints 与 profile 由本地源码生成，并在捕获索引时识别为自有文件。

组件索引不声明 Target；Target、能力和必需文件仍以 Provider declaration 为事实源。来源、成员、许可、声明闭包或离线 JSON 快照不一致时构建失败，普通发布不会自动刷新索引。

## 公开安装清单

顶层字段为：

```text
schemaVersion: 3
repository: https://github.com/retrom-project/retrom-runtime
sourceTreeSha256: <runtime 构建源树摘要>
release: {repository, tag, commit} 或 null
tool: <host tool 的 runtime 资产记录>
components: [{id, version, descriptor}]
providers: [{providerId, providerVersion, bundleSha256, manifestSha256,
             moduleSha256, fileCount, unpackedSizeBytes, package, components}]
```

组件引用示例：

```json
{
  "id": "example-core",
  "version": "retrom-core-4.2.3-r1",
  "descriptor": {
    "source": {
      "kind": "github-release",
      "repository": "https://github.com/retrom-project/EmulatorJS",
      "tag": "retrom-core-4.2.3-r1",
      "commit": "<40 位 Git commit>",
      "asset": "emulatorjs-core-example.json"
    },
    "format": "emulatorjs-component-v1",
    "sizeBytes": 1234,
    "sha256": "<核心 JSON 原始字节的 64 位摘要>"
  }
}
```

示例占位值不能通过验证。`version` 与核心 JSON 来源的 tag 必须一致，禁止浮动 tag、重复 ID、无消费者的引用及额外字段。下载地址从 repository、tag 和单一资产名推导。`descriptor.format` 选择既有核心 JSON 的读取格式；当前支持 EmulatorJS component、assets 及 files 形式的正式产物 JSON，无需为本次 runtime 调整重新打核心 tag。

顶层不再提供第三方 `artifacts` 或成员表，Provider 也不再携带 `files`。每个 Provider 的 `components` 只包含它实际使用的组件 ID；同一组件可以由两个 Provider 共用。完整期望文件仅由其自有包内的 `integrity.json` 承载。

`tool` 与两个 `package` 是恰好三个自有资产记录，均为 `{id, source: {kind: "runtime", asset}, format: "tar.gz", sizeBytes, sha256}`。它们从顶层 `release` 继承发行 repository、tag、commit。每个 Provider 只能使用自己的包，不能复用 host tool 或另一个 Provider 的包。两个 Provider 的版本须与 runtime tag 一致。`release: null` 仅表示本地候选，不能解析正式自有资产 URL 或成为生产 pin。

## Provider 安装 profile

每个 `*-own-*.tar.gz` 新增根文件 `component-profiles.json`：

```json
{
  "schemaVersion": 1,
  "providerId": "retrom-runtime",
  "components": [{
    "id": "example-core",
    "assets": [
      {"asset": "core.wasm", "format": "raw", "path": "assets/example/core.wasm"},
      {"asset": "site.tar.gz", "format": "tar.gz", "mounts": [
        {"memberPrefix": "dist", "pathPrefix": "assets/example/site"},
        {"member": "COPYING", "path": "licenses/example/COPYING"}
      ]}
    ]
  }]
}
```

`raw` 只映射一个完整资产；归档支持 `zip`、`7z`、`tar.gz`，使用目录前缀挂载或精确成员重命名。前缀为无尾斜杠的安全相对目录名，空字符串表示根；按完整目录边界匹配。安装器由 integrity 的期望路径反推所需成员，只提取明确需要的文件；不会因一个前缀挂载复制归档中所有内容。成员路径、最终路径、重复映射和组件闭包仍必须校验，不执行脚本或文本变换。

profile 仅含选择与挂载信息，没有成员 hash、大小或媒体类型。它与 `client.mjs`、`provider.json`、`provenance.json`、`runtime-fingerprints.json` 一样属于自有文件，并进入 integrity。`integrity.json` 自身不包含在其文件条目内，字节采用两空格缩进 JSON、UTF-8 路径排序和末尾换行，其摘要是 `bundleSha256`。传输包摘要验证下载字节，integrity 验证最终文件树，二者分别校验。

完整物化和离线发行共用 `scripts/component-profiles.mjs` 的 `loadComponentProfiles`，从相同来源、引用和快照生成相同 profile 字节。完整 V1 candidate 可以覆盖核心字节；profile 继续使用稳定安装布局，真实 candidate 文件和 fingerprints 仍按实际字节生成。新增 profile 或调整传输方式不改变核心文件指纹和 checkpoint 格式；Bundle 摘要会随自有文件变化。

## 构建与依赖更新

普通发布运行：

```bash
npm ci
npm run components:check
npm run release:build
npm run distribution:check
npm run package:check
```

输出 `release/distribution/`，严格只有 `runtime-inputs.json`、对应版本 host tool 和两个 `*-own-*.tar.gz`。构建读取已校验的组件索引、引用和核心 JSON 快照，不读取完整 stage，不下载第三方 Release，也不将核心字节写入发布包。正式 tag 和 RC 均要求同一提交的 quality workflow 成功。

更新依赖时先在所属核心仓库完成必要的源码、构建和正式 Release；只变更实际更新的组件版本，再运行事务式更新：

```bash
npm run components:update
npm run provider:check
npm run components:verify
npm run package:check
```

`components:update` 先构建当前 runtime 声明，复用未变化组件的已认证 JSON，只下载新增或变化的核心 JSON。随后使用冻结的元数据和固定 Release 资产，在被忽略的事务目录中完整物化。此时旧索引可以过期；临时 bootstrap Provider 明确省略 profile，仅供捕获新索引，不能作为最终候选发布。

完整物化校验资产、成员、许可和源码材料后，更新命令生成新的索引、引用与原始 JSON 快照，保留旧组件元数据备份，再事务性激活新事实。最终 Provider 必须使用默认的严格离线 helper 重建，带上新 profile；随后验证逐文件等值、client、fingerprints、integrity、Bundle 与源树摘要，再发布完整候选和四资产发行目录。任一步失败都会恢复先前的组件元数据与构建输出，不留下半套新锁。新事实不能来自手写 hash 或未验证的候选字节，本地 core override 和未声明文件继续被拒绝。

只验证当前已锁定来源时，仍可运行 `npm run provider:build`；更新核心 pin 应从 `components:update` 进入，不能先用旧锁构建最终 profile。`components:verify` 重新推导索引，并要求索引发行与完整物化的所有最终文件、profile、client、fingerprints、integrity 和 Bundle 摘要逐项相等。CI 对组件来源、索引及成员映射变更执行完整物化；普通源码变更运行离线发行和已有源码、浏览器门禁。runtime 仓库不编译第三方核心。

完整物化默认使用当前 runtime 的 `.cache/provider-downloads/native/<sha256>/archive` 缓存。可通过 `RETROM_PROVIDER_DOWNLOAD_CAS_ROOT` 指定另一个绝对路径，其布局同样是 `<root>/<sha256>/archive`；它只作为只读来源，不写入其中的 archive、成员索引、安装记录或 GC 锁。命中必须同时校验准确大小和 SHA-256；损坏缓存不能作为成功结果。未命中仍执行原有受限 HTTP 下载及全部来源、成员和文件核验，再以锁和原子发布写入 runtime 自己的缓存。未变化核心可复用原字节，只有新资产需要传输。这是完整构建的缓存选项，普通发行不依赖该缓存，也不因此联网取核心。

引用和 profile 的解析、校验由 `scripts/component-references.mjs` 提供；安装清单和索引的公共校验仍在 `scripts/component-index.mjs`。构建与 `check-distribution` 既检查元数据闭包，也核对真实自有包和完整物化目录。

EmulatorJS 前端、共享元数据和核心仍按组件单独维护，见 [前端维护说明](emulatorjs-frontend.md)。一个仓库可以发布多个独立组件，更新一个核心不要求重发其余核心。历史导入的源码归属以 fork 记录的实际证据为准。

## Retrom 安装与缓存生命周期

Retrom 的 `data/runtime-inputs.json` 固定正式清单。首次启动安装器与 PFB 下载器共用下载实现：先验证引用的核心 JSON 与自有包，从 profile 和 integrity 构造完整安装计划，再下载实际需要的核心资产。它分别验证 JSON、资产和最终文件，准备成功后原子激活。同一已安装清单的后续启动跳过下载；更新镜像仅取得新引用或发生变化的资产，未变核心复用已验证缓存。

激活成功后，清理不再被活动安装引用的受管旧 Bundle、核心 JSON 和缓存资产。例如 `a/b/c` 更新为 `a/b/c1`，保留 `a/b`，成功准备并激活 `c1` 后删除不再使用的 `c`；仍被其他活动安装引用的共享资产保留。失败时继续保留原活动安装及其所需缓存，不提前清理。

已发布 V1、V2 输入的读取路径保留。显式完整 Provider/PFB candidate 继续产生 V1 描述与 chunks，且包含同样的 profile 字节；这些完整候选不进入正式上传集合。正式发行只选择 `release/distribution/` 的四个资产。

首次接入尚未发布的 native core 时，完整 PFB candidate 将经过候选描述校验的核心资产纳入自身 integrity 和 provenance。其 component profiles 继续使用已发布基线：只清空 `developmentInputs` 后，重新按提交的索引、引用和原始 metadata 校验全部正式输入。正式源、本地资产或 EmulatorJS catalog 的任何漂移仍会失败。该路径仅由 PFB candidate 构建显式启用，不改变正式组件索引，也不允许将开发核心发布为 Distribution V3。
