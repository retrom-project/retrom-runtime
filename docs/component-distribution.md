# 组件索引与安装清单

runtime 的发布只交付完整安装清单、配套 host tool 和两个 Provider 的自有文件包。第三方核心保留在所属仓库的不可移动 Release 中；清单按需引用具体资产和归档成员，不再把这些字节复制到每个 runtime Release。一次只修改一个核心时，新清单可以引用该核心的新 tag，其余核心继续引用原有 tag。

分发清单使用 `runtime-inputs.json` 的 `schemaVersion: 2`。这是对已发布的分块传输描述的调整；Provider Module、Provider manifest、integrity 和 checkpoint 契约仍保持当前 V1。Retrom 首次安装与 PFB 下载器的接入是后续工作；在消费者完成接入前，不能将这种清单写入它们的生产固定版本。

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
