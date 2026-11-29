# 官方活动自动同步

`apps/sync` 每天启动 OpenAI Agents API 任务。Agent 在 OpenAI 端交替使用官方网页搜索和本站 Remote MCP（`https://fripsi.de/mcp`），自行查询已有活动、提案、预览并发布。MCP 工具在网站进程内执行，通过共享 `ChangeService` 写入同一个 SQLite。活动更新不需要重建网站。同步任务的主机部署见 [部署与运维](oci-deployment.md#官方活动同步)。

## 运行流程

```text
systemd timer（每 5 分钟）→ 官方公告正文哈希比较 → 有变化才启动 OpenAI Agent
                  ├─ web_search：阅读 fripside.net 官方公告
                  ├─ events.search / get / check_duplicate：通过 MCP 查询当前数据
                  ├─ sources.read → sync.propose：提交来源版本和证据段落ID
                  ├─ changes.preview：取得预览及 preview_digest
                  └─ changes.publish_automatic：直接发布已授权变更
```

每个日本日历日最多建立一个常规任务。先读取最近 60 天公告目录（最多 4 页）与未来活动的官网来源。未来活动的公告常在原地址更新（改开始时间、补出演者或当期主题），所以每轮全部重读，按活动日期从近到远，不占轮转名额；其余公告优先读取未发现的，再按最早刷新时间轮转，每轮最多 24 篇。比较正文哈希，每轮最多向模型提交 16 篇有变化的公告，超出的留到下一轮；没有新增或正文变化时不调用模型。5 分钟一次的 timer 用来收取未完成任务，当天结束后不再调用模型。单个任务仍可能包含多轮推理、搜索和 MCP 调用，按实际用量计费。`OPENAI_MODEL` 当前默认 `gpt-6.1-terra`；遇到证据冲突、关键日期/会场/状态变更、遗漏公告或模型请求复核时，自动交给 `gpt-6.1-sol` 复核一次；复核仍可自主发布，只有官方资料不足才留下待处理事项。

不再预先把整份活动库交给模型。Agent 按需查 MCP，获取实时 ID、来源和版本。调度器保存固定任务输入与 session ID，失败重试使用同一幂等键；最多重试五次，超过一小时取消并结束。任务可能在最终报告前已发布部分内容，失败不会自动撤销已发布记录。不得通过创建新任务重试整批写入。

## 两类 MCP 身份与发布规则

普通用户仍使用原来的 Access/OAuth 身份，`changes.publish` 要求逐次人工确认。

每日 Agent 使用专用自动化身份：

- sync 为当天 run 签发有效期一小时的 HS256 JWT，身份固定为 `official-sync-agent`，audience 精确匹配目标 MCP 地址。
- MCP 检查签名、有效期、run 是否仍活跃及 run 的 `auto_publish` 授权。
- 自动身份只暴露活动查询、`sync.propose`、预览，以及获授权时的自动发布工具；不能调用普通发布、下线或归档工具。
- 只能发布关联到当前 run 的提案；同一任务最多处理 20 条变更。必须带服务端预览返回的摘要，记录变化后需重新预览。
- 无需逐条人工确认，但来源、重复检测、乐观锁、幂等及审计继续由服务端执行。

官方活动任务只维护活动日历，不修改歌曲、专辑曲目、歌单，也不修改未公开活动或公开路径。歌单由下文单独的[歌单搜集任务](#歌单搜集任务)处理。日期不明不创建活动；参数、证据、版本错误先自动修正两轮，仍不确定则自动请求 Sol 复核。重复事项不重复创建；真正缺证据的提案保留在 `/admin/changes`。

MCP 的 `sources.read` 独立读取官网正文，为每段生成 ID，并返回正文版本哈希。提案引用段落 ID，避免模型拼接不连续引文；发布前刷新正文核对版本、日期、开始时间、场馆和状态。只读取公开正文，不读取会员内容。限制响应大小和重定向域名；模型仍可能遗漏或出错。

## 歌单搜集任务

`SYNC_SETLISTS_ENABLED=true` 时，当天的官方活动任务结束后，如果有刚结束、站内还没有歌单的演出，再启动一个独立任务（`setlists-<日本日期>`）为它们查找歌单。它与官方活动任务共用调度、预算组、工具调用上限和 Bark 通知，但身份、提示词和可用工具都不同。

- **范围**：已公开、未归档、未取消或延期的 LIVE（专场、拼盘），结束后 30 天内，且没有任何歌单、也没有待审核的歌单提案。结束后第 1、2、3、5、7、10、14、21、30 天各找一次，找到即停；每次最多 5 场。历史上缺歌单的演出不在范围内。
- **来源**：歌单通常不在官网，Agent 的网页搜索不限域名（LiveFans、音乐节官网、媒体报道、粉丝博客）。来源页面写入歌单来源；来自 `fripside.net` 的标为“官方”，其余标为“来自报告”。服务端不抓取这些页面，无法核对曲目是否与页面一致。
- **工具**：只有 `sync.find_songs`、`sync.create_song`、`sync.propose_setlist`、`changes.preview` 和（获授权时）`changes.publish_automatic`，不挂载任何活动工具。
- **先查歌再建歌**：每首歌先用 `sync.find_songs` 查音乐库，比较时忽略大小写、全半角、空格和标点，同时比对别名、各版本标题，以及去掉 `-version2024-` 这类版本标记后的歌名。确认没有才调用 `sync.create_song`；服务端建歌前按同样规则再查一次，命中则拒绝并返回已有歌曲。每个任务最多新建 6 首。自动新建的歌曲只有歌名和原唱，备注注明“发行信息尚未核对”，Bark 通知会列出歌名供核对。
- **服务端约束**：只能为任务启动时确定的那几场演出新增歌单，不能修改或替换已有歌单；每首曲目必须对应已有歌曲；发布前须预览且无警告。提案、发布都写入 `audit_logs`（`actor_id=official-sync-agent`、`channel=mcp`）。
- **没找到或不确定**：不发布，等下一个重试日；已提交但未能发布的提案留在 `/admin/changes`，有待审核提案的演出不再重复搜集。歌单任务不触发 Sol 复核。

Agent 读取的是任意网页，页面内容可能包含诱导性文字。上述约束把它能造成的影响限制在：给这几场演出各加一份歌单，以及新建有限的几首歌曲。出错时在后台修改或删除歌单、合并或删除多余歌曲即可。

## 配置

配置只保存在各环境主机的 root 0600 环境文件中，不放 GitHub CI、仓库或浏览器。GitHub CI 只测试和构建，不调用真实 OpenAI。

`/etc/fripside/sync.env`（同步任务，模板 `ops/oci/sync.env.example`）：

| 名称 | 内容 |
|---|---|
| `OPENAI_API_KEY` | OpenAI 项目 API key，需具备 `api.agents.read`、`api.agents.write`、`api.responses.write` |
| `AUTOMATION_SIGNING_SECRET` | 随机密钥（至少 32 字节），与同一环境 `web.env` 中的值相同 |
| `MCP_ENDPOINT_URL` | MCP 完整 HTTPS 地址，以 `/mcp` 结尾 |
| `OPENAI_MODEL` / `OPENAI_REVIEW_MODEL` | 常规任务模型（默认 `gpt-6.1-terra`；`gpt-6-luna` 更便宜，但写正文和遵守更新规则不如 Terra 稳定）/ 自动复核模型（默认 `gpt-6.1-sol`） |
| `SYNC_DISCOVERY_ENABLED` | 默认 `true`，正文未变时跳过模型 |
| `SYNC_SETLISTS_ENABLED` | `true` 启用歌单搜集任务，默认 `false`；是否直接发布同样由 `SYNC_AUTO_PUBLISH` 决定 |
| `SYNC_BUDGET_USD` | 预算组软上限，代码默认 1 美元，配置模板为 3 美元（Terra 的单轮预留为 0.6 美元，加上复核和歌单任务需要高于 1 美元）；不是每日预期花费 |
| `SYNC_BUDGET_GROUP` | 默认按日本日期分组；验收时可指定共享测试组 |
| `SYNC_EVAL_ENABLED` | 默认 `false`；开启后优先运行已排队的固定样例评测 |
| `SYNC_ENABLED` | `true` 启用调度，默认 `false` |
| `SYNC_AUTO_PUBLISH` | `true` 授权当日任务直接发布，`false` 只生成提案 |
| `BARK_ENABLED` / `BARK_DEVICE_KEY` / `BARK_SITE_URL` | Bark 通知，见下文 |

`/etc/fripside/web.env`（MCP 一侧）：`AUTOMATION_SIGNING_SECRET`（同上）、`AUTOMATION_AUDIENCE`（必须与 `MCP_ENDPOINT_URL` 完全相同）、`MCP_RESOURCE_URL`（MCP 的 origin，不含 `/mcp`）。

OpenAI 收到的是短期 MCP 凭据，不会收到签名密钥；凭据不写入数据库的任务输入。staging 和生产使用不同的密钥、MCP 地址和数据库。修改 `sync.env` 在下一次 timer 运行时生效；修改 `web.env` 需要重启 `fripside-web.service`。

### MCP 前面另有 Cloudflare Access 时

保持 Access 保护。为该 MCP 应用创建 Service Token 并添加允许它的 **Service Auth** 策略，在 `sync.env` 中配置 `MCP_ACCESS_CLIENT_ID` 和 `MCP_ACCESS_CLIENT_SECRET`。sync 把它们作为 `CF-Access-Client-Id` / `CF-Access-Client-Secret` 请求头交给 OpenAI，用于通过外层 Access；站点内的任务身份仍由短期 JWT 验证。

## 启用与验收

相关 migration（0008–0011）已在两套环境执行。遵循 [发布流程](./release-workflow.md)，取得对应环境授权后：

1. 在主机上配置 `sync.env` 与 `web.env` 中的同步相关变量，确认 MCP 能被 OpenAI 通过 HTTPS 访问。
2. 在 staging 用 `SYNC_ENABLED=true`、`SYNC_AUTO_PUBLISH=false` 检查检索、认证和提案，再以 `true` 验收直接发布；结束后恢复 `SYNC_ENABLED=false`。
3. 生产单独配置，不用 staging 数据库覆盖生产。

普通本地测试使用模拟请求，不产生 OpenAI 费用。真实 Agent 无法访问开发机的 localhost MCP；端到端验收使用可访问的 staging HTTPS 地址。

## 运维

后台 `/admin/data` 汇总同步的运行情况：最近一次任务及其结果、近 30 天的任务数与估算费用、已抓取公告与未处理正文、Bark 通知积压，以及分页的任务列表（公告数、关联提案的当前状态、工具调用、费用、通知）。页面只读这些表，不能启停任务；最近一次任务失败，或超过 36 小时没有新任务时会标出来（staging 停用同步，显示“没有新任务”属于正常）。

`official_sync_runs.result_json` 是 Agent 的报告；`summary_json` 从真实关联的 change set 状态生成，不能只相信模型声称已发布。`official_sync_changes` 记录任务、提案与预览摘要。`audit_logs` 使用 `actor_id=official-sync-agent`、`channel=mcp` 记录写入，后台 `/admin/audit` 可查。

将 `SYNC_ENABLED=false` 可停止后续调度，但已运行的 OpenAI 任务仍可能在一小时有效期内调用 MCP。要立即撤销某个任务，可将其 run 标记为失败并取消 OpenAI session；轮换签名密钥会撤销该环境所有旧自动化凭据。`SYNC_AUTO_PUBLISH` 是新任务的授权配置，不回溯撤销已签发任务；当前任务的权限以 run 记录为准。

定期按需要清理历史同步记录和 OpenAI sessions。清理 run 前需先处理关联的 `official_sync_changes` 外键记录。回滚代码不撤销已发布内容。

参考：[Agents API MCP](https://developers.openai.com/api/docs/guides/agents-api/tools/mcp)、[Agents API quickstart](https://developers.openai.com/api/docs/guides/agents-api/quickstart)、[Access Service Tokens](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/)。

## v2 编辑规则与费用控制

- 同日第1部/第2部独立；仅仅时间不同不代表独立活动，明确改期更新原活动。
- FC 旅行作为跨日 EVENT，未独立售票/报名的 mini live 写进正文。公开的会员网播和现任成员个人出演可以收录。
- 标题保留日文。正文（`remark`）用简体中文按简单 Markdown 书写，写公告里访客用得上的信息：出演者、开场时间、票价与售票期间、参加条件、收看方式、版本与特典、收录曲目等；人名、地名、会场、店铺和作品名保留官方原文；不写其他字段已有的内容、通用注意事项和查证过程（后者写进提案的 reason）；公告没有可写的信息时留空。交给模型的公告所对应的未结束活动，正文缺少公告里的信息时可以只更新正文补全；已结束的活动不为正文更新。模型把换行写成字面 `\n` 时服务端会还原。
- 生日纪念日、会员制度、物流和报名截止不自动建日历。未知时间、未公开会场无需人工介入。
- 只开放所需 MCP 工具，不向模型返回整库或来源编辑者身份；同一 run 最多 240 次工具调用。
- `official_sync_sources` 保存正文/已处理哈希；`official_sync_reviews` 与 `official_sync_source_reviews` 保存自动复核状态。提案可修证据、重做预览或丢弃自身未发布错误草稿，已发布记录不自动清理。
- 模型启动前预留预算，用量按 session/turn 幂等记录，搜索调用另计。用量可能延迟到达，缺失时保留保守预留，不能按零元计算。预算是软控制，正在进行的调用可能超出；最终费用以 OpenAI 账单为准。

固定样例评测位于 `apps/sync/src/eval-cases.ts`。`scripts/prepare-sync-evaluation.ts` 仅生成忽略目录下的排队 SQL 与输入指纹，不自动部署、调用模型或发布活动。两模型使用相同冻结输入、medium reasoning、default service tier，无工具、无数据库内容写入；14 例是压缩事实与标明的合成对照，不是完整官网抓取准确率。预期答案不进入模型输入。临时验收入口不属于应用代码，测试后应关闭并删除临时密钥。

## 运行状态

生产启用 `SYNC_ENABLED=true`、`SYNC_AUTO_PUBLISH=true`；staging 保持 `SYNC_ENABLED=false`。歌单搜集任务默认关闭，在主机的 `sync.env` 中设 `SYNC_SETLISTS_ENABLED=true` 后从下一次 timer 运行起生效。两边固定样例评测均关闭。生产每天最多启动一次同步，5 分钟一次的 timer 用于收取任务进度；正文没有变化时跳过模型。预算组按日本日期划分，每日 $1 软控制不是预期日均费用。

生产和 staging 数据库独立，生产活动更新不会自动复制到 staging。停止生产同步：在生产主机把 `sync.env` 的 `SYNC_ENABLED` 改为 `false`（下一次运行生效），或 `sudo systemctl stop fripside-sync.timer`。合并代码不会修改运行开关。

## Bark 有更新通知

生产同步任务通过 Bark 官方 HTTPS API 发送个人通知，不额外调用 OpenAI。`BARK_ENABLED=true` 且配置了 `BARK_DEVICE_KEY` 才工作；staging 默认 `BARK_ENABLED=false`。设备 key 只存在 `sync.env`，不进入 Agent 输入、数据库通知内容、Git 或日志。`BARK_SITE_URL` 用于构建站内链接，生产为 `https://fripsi.de`。

每个自动同步任务结束后，按数据库里实际发布的活动合并为一条通知；同一活动在该轮的多次修改合并显示，草稿和无变化结果不推送。任务最终失败或 Sol 复核后仍有事项未解决，会单独在该轮通知中说明，部分已发布内容也会保留。正常的自动复核过程不通知。通知以本次任务最终结果为准，而不是官网一更新就实时发送；官网发现仍沿用日常同步频率。后台手动编辑本期不发送通知。

通知首次启用时保存激活时间，不补发之前已结束任务的历史通知。`official_sync_notifications` 保存无凭据的消息快照及状态，发布提交后由 timer 独立收取，因此即使同步停用或某轮已失败，待发消息仍可重试。无变化的已结束任务记录为 skipped，避免队首空任务挡住后续更新。

发送采用带过期时间的领取锁，确认 Bark HTTP 成功且返回 code=200 才标记 sent。失败从 5 分钟开始退避，最长间隔 6 小时；通知失败不回滚发布、不重跑 Agent。网络丢失确认时仍可能出现少量重复投递，设备是否显示受 iOS 通知权限、专注模式和网络影响。

手机端安装开发者 Finb 的 Bark 并允许通知，在生产主机的 `sync.env` 保存 `BARK_DEVICE_KEY`，只填官方推送地址最后一段 key。无需把完整地址或 key 发到聊天，也无需配置到 GitHub CI 或 `web.env`。

Bark 自定义图标使用公开地址 `https://fripsi.de/bark-icon-v2.png`（iOS 15+）。PNG 由专用 `apps/web/public/bark-icon-v2.svg` 导出为 512×512，沿用站点波形与深蓝配色，取消方框并为圆形裁切和右下 Bark 角标预留边距；图标在发送时加入，因此旧的待发消息也可使用。更新图标时先确认新的生产静态资源可公开访问。更新图片需改版本化文件名，避免 Bark/iOS 缓存旧图；staging 也使用生产公开图标，避免 Access 阻挡图片下载。
