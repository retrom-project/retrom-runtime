# 组件索引与安装清单

runtime 的发布只交付完整安装清单、配套 host tool 和两个 Provider 的自有文件包。第三方核心保留在所属仓库的不可移动 Release 中；清单按需引用具体资产和归档成员，不再把这些字节复制到每个 runtime Release。一次只修改一个核心时，新清单可以引用该核心的新 tag，其余核心继续引用原有 tag。

分发清单使用 `runtime-inputs.json` 的 `schemaVersion: 2`。这是对已发布的分块传输描述的调整；Provider Module、Provider manifest、integrity 和 checkpoint 契约仍保持当前 V1。Retrom 的版本固定工具、首次启动安装器与 PFB 下载器已经支持这种清单；已发布 V1 输入的读取器继续保留，用于现有正式描述文件。

## 仓库中的组件索引

`components/lock.json` 是经过完整物化核验后提交的元数据，不包含第三方二进制。顶层字段如下：

| 字段 | 内容 |
| --- | --- |
| `schemaVersion` | `1`，组件索引自身的首次契约 |
| `inputs` | `providerSourcesSha256`、`emulatorJsSourceCatalogSha256`，绑定两份来源声明的规范 JSON 摘要 |
| `artifacts` | 去重的传输资产表 |
| `providers` | `emulatorjs`、`retrom-runtime` 各自的第三方最终文件表 |

Provider 的文件条目只允许 `assets/` 或 `licenses/` 下的路径；运行时自有 bridge、生成的 client、Provider 声明和完整性文件由发布构建产生。两个 Provider 可以共用同一个资产，资产在顶层只登记一次。组件索引不声明 Target；Target 及其必需文件仍由现有 Provider declaration 决定。发布构建必须核对声明文件与索引、自有文件的完整闭包。

每个资产具有以下字段：

```json
{
  "id": "emulatorjs-core-example",
  "source": {
    "kind": "github-release",
    "repository": "https://github.com/retrom-project/EmulatorJS",
    "tag": "retrom-core-4.2.3-r1",
    "commit": "<40 位 Git commit>",
    "asset": "emulatorjs-core-example.7z"
  },
  "format": "7z",
  "sizeBytes": 1234,
  "sha256": "<64 位归档 SHA-256>"
}
```

该示例仅说明字段，示例摘要不能通过验证。GitHub 来源必须同时固定 repository、tag、commit 和单一资产名，不接受 `latest`、`main` 等浮动名称。npm 来源使用 `{kind: "npm", package, version, integrity}`，固定精确版本与 SHA-512 SRI，格式必须是 `tar.gz`。下载地址由这些字段推导，不另存一个可能与来源不一致的 URL。

文件条目是 `{path, artifactId, member, sizeBytes, sha256, mediaType}`。`path` 是 Provider 内的最终相对路径。`member` 是源归档内的完整成员名，不隐式剥离根目录，也不执行脚本或文本改写。`format: "raw"` 时 `member` 必须为 `null`，文件大小和摘要必须等于整个资产；其他格式支持 `zip`、`7z`、`tar.gz`，每个成员仍独立校验最终大小、SHA-256 和媒体类型。同一资产成员映射到多个最终位置时，必须声明相同字节。

索引验证拒绝路径穿越、绝对路径、反斜杠、重复最终路径、重复资产身份、缺失引用、无用资产和额外字段。两个 Provider 的同名相对路径属于各自的安装目录，不互相覆盖。

## 完整分发清单

完整清单复用资产与文件字段，顶层为：

```text
schemaVersion: 2
repository: https://github.com/retrom-project/retrom-runtime
sourceTreeSha256: <runtime 构建源树摘要>
release: {repository, tag, commit} 或 null
tool: {artifactId}
artifacts: [第三方资产、host tool、自有 Provider 包]
providers: [两个 Provider 的身份与完整最终文件表]
```

清单额外登记恰好三个 `source: {kind: "runtime", asset}` 资产：host tool 和每个 Provider 各一个自有包，均为 `tar.gz`。它们从顶层 `release` 继承 repository、tag、commit，避免在清单内重复或伪造发行身份。`release: null` 表示本地开发候选，没有已发布下载 URL，不能成为生产 pin；此时尝试解析 runtime 自有资产下载地址会失败。正式 tag 必须与两个 Provider 的版本一致。

每个 Provider 只能引用自己的一个自有包，不能交叉使用另一个 Provider 包或 host tool。自有包中的成员名就是最终 `path`。`client.mjs`、`provider.json`、`provenance.json`、`runtime-fingerprints.json`、`integrity.json` 均由该自有包提供；运行时自有 bridge、许可和 ContentIO 文件也放在所属包内。

Provider 身份字段为 `providerId`、`providerVersion`、`bundleSha256`、`manifestSha256`、`moduleSha256`、`fileCount`、`unpackedSizeBytes`，另带完整 `files`。传输大小/摘要描述实际下载包；文件大小/摘要描述最终安装结果，两者分别验证。

`integrity.json` 由全部最终文件中除自身以外的条目构成。条目只含 `path`、`sizeBytes`、`sha256`、`mediaType`，按路径 UTF-8 字节顺序排序，序列化为两空格缩进 JSON 并以换行结束。其 SHA-256 是 `bundleSha256`，与压缩算法、归档成员布局、资产分组无关。完整清单还记录 integrity 自身的大小和摘要，并核对文件总数、总大小、Provider 声明摘要与客户端模块摘要。

修改来源时先完整下载、验传输摘要、解出所需成员、验最终文件、核对 Provider 闭包，再更新组件索引。普通 runtime 发布使用已锁定文件元数据生成这些身份和自有产物；它不需要下载第三方核心。源树摘要、声明闭包或文件摘要不一致时必须失败，不能自动刷新锁或跳过核验。

## 验证接口

`scripts/component-index.mjs` 提供 `validateComponentIndex`、`validateDistributionManifest`、`artifactUrl`，以及 `providerIntegrity`、`sha256`、`canonicalJson`、`jsonBytes`、`compareUtf8`。组件索引错误使用 `COMPONENT_INDEX_INVALID`，完整清单错误使用 `RUNTIME_DISTRIBUTION_INVALID`。验证器检查元数据闭包；构建和完整物化门禁还必须检查实际包字节与实际 Provider 文件树。

## 构建与依赖更新

普通发布只运行：

```bash
npm ci
npm run release:build
npm run distribution:check
```

输出目录是 `release/distribution/`，严格只有 `runtime-inputs.json`、对应版本的 host tool 和两个 `*-own-*.tar.gz`。不读取 Provider 下载缓存或完整 stage，不请求第三方 Release，也不将其字节写入发布包。`components:check` 可独立验证锁文件与当前来源声明。正式 tag 发布还要求同一提交、同一仓库的 `quality` workflow 已成功；RC 也必须通过这道门禁。

首次生成索引或更新依赖时，先在所属 fork 构建并发布需要变化的组件，只更新相应来源声明。完整快照可以同时引用多个 tag；不批量替换未变化组件的 tag。然后运行：

```bash
npm run provider:build
npm run components:update
# lock.json 改变 sourceTreeSha256；从已验证 stage 刷新完整 Provider，无需再次下载。
node scripts/provider-release.mjs build
npm run provider:check
npm run components:verify
npm run package:check
```

`components:update` 从完整、已校验的 Provider 与 materialized input 捕获每个第三方文件和其原始资产/成员，复核已有 pin、许可和源码材料，并拒绝未声明文件与本地 core override。不能用一个看似合理的手写 hash 代替完整物化。`components:verify` 重新推导来源映射，与提交的锁逐字段比较；随后要求索引构建和完整构建的所有最终文件、client、fingerprints、integrity 与 Bundle 摘要完全相等。CI 对组件来源、索引、成员映射变更执行此完整验证；普通 runtime 代码变更只运行离线索引构建和现有源码/浏览器门禁。

EmulatorJS 前端、共享元数据与历史核心使用各自独立的归档/成员索引，见 [前端维护说明](emulatorjs-frontend.md)。已有核心 fork 的编译与 Release 仍归各自仓库。历史导入组件的来源证据以 fork 中记录的实际资料为准，不将归档重新打包的 Git commit 冒充原始核心源码 commit。

## Retrom 安装与缓存生命周期

Retrom 的 `data/runtime-inputs.json` 固定正式分发清单，首次启动安装器与 PFB 下载器使用同一个 V2 下载与安装实现。它验证清单身份、资产大小与摘要、归档成员及完整文件闭包，复用已验证的缓存，并在所有文件准备成功后原子激活完整安装。同一已安装清单的后续启动跳过下载；更新镜像时只下载发生变化的资产，未变的核心继续复用。

激活成功后，安装器清理不再被活动安装引用的受管旧 Bundle 和缓存资产。例如 `a/b/c` 更新为 `a/b/c1` 时保留 `a/b`，下载并激活 `c1` 后删除不再使用的 `c`；共享缓存中仍有其他活动安装引用的资产继续保留。下载或校验失败时保留原活动安装及其所需缓存，不提前清理。消费者验收覆盖空缓存首次启动、同版本重复启动、增量更新、成功后的清理和失败后的原安装保留。

已发布 V1 输入的读取路径继续保留。显式完整 Provider/PFB candidate 构建仍可生成 V1 描述与 chunks；这些顶层候选输出不进入正式上传集合。正式发布只选择 `release/distribution/`，并继续通过四资产闭包检查。
