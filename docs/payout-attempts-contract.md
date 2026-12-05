# 三方出款尝试接收契约 v1

采集机通过 HTTPS 向同一项目 `POST /functions/v1/payout-attempts-ingest` 发送 UTF-8 JSON。此文为对接契约，入口实际发布及首批真实回执由维护方核验。原有提现明细上传继续使用原接口。以下示例为合成字段，不得作为正式数据上传。

## 身份与范围

`Content-Type: application/json`。每个请求只使用一种现有采集密钥头：AR 使用 `X-AR-Key`，NEWAR 使用 `X-Newar-Detail-Key`，YASH 使用 `X-Yash-Key`。若现有网关配置需要公开项目 apikey，沿用该公开值。数据库服务端密钥只保存在接收服务中。接收方根据头确定来源，拒绝与 JSON 不符的来源，再核对凭证有效期、撤销状态及精确来源和平台授权。AR / NEWAR 传原生平台拼写，NEWAR 要有该平台 `withdraw` 范围。印度 INR 的 NEWAR 采集机以 `DhaniWin` 为原生平台名。早期待传包中的 `DHANIWIN` 仅在该来源、国家和币种下作为兼容拼写，服务端仍核对 `DhaniWin/withdraw` 授权，存入同一平台。已冻结的包按原始字节重试，回执摘要仍取原始请求。YASH 固定 `YASHBET`、`IN`、`Asia/Kolkata`、`INR`，后台显示名 YASH.BET。`local_date` 按主单申请时间所在平台的当地日期。`currency` 为本范围主单原始币种，不能拿折算金额生成第二笔主单。每个 attempt 的金额只能使用该范围同币种源金额；未提供同币种金额时置 null。多币种分开报送和汇总。旧 AR 印度与越南各当地日分别核验本币和 USDT。已核实 USDT 为零时发送其独立的零封账；不能核验时保留部分覆盖。

## 批次与稳定标识

`run_id` 为一次平台、当地日、币种快照的 UUID。同一范围的新修订用新的 UUID 和较晚的 `observed_at`，快照内各批使用完全相同的 `observed_at`；该值是 UTC/带偏移的快照观察时刻。一次重试须原样保存已冻结的整个 HTTP body 字节及同一 `batch_id`。`batch_id` 为每批独立 UUID（含 seal）。`payload_sha256` 在回执中是实际请求 body UTF-8 字节的 SHA-256 小写十六进制。

一个主单的业务身份为 `source + country_code + platform + order_id`。发送稳定的源主单号；新 AR 不使用上层展示别名替换源平台名。一次尝试身份是同一主单下稳定的 `attempt_id`（优先源 attempt ID、唯一子单号或源三方单号；确实无原生 ID 时可用有来源依据、在重读中保持固定且能区分重复失败的业务键）。不能按页码、数组位置、当次序号、当前状态或本次采集时间临时生成。确实不能区分尝试时，不编造尝试，保留主单，`expected_attempt_count` 置 null，范围只能是部分。一个快照内同键数据是不可变的，跨批完全一致的重发只计一笔；如需纠正字段或修订状态，请生成下一快照。查询对一个日期、平台及币种只选一个版本，不能跨版本累加。

## 数据请求

```json
{"version":1,"action":"batch","source":"NEWAR","country_code":"IN","platform":"MAANWIN","local_date":"2026-12-02","currency":"INR","observed_at":"2026-12-03T01:00:00Z","run_id":"00000000-0000-4000-8000-000000000001","batch_id":"00000000-0000-4000-8000-000000000002","orders":[{"order_id":"EXAMPLE-ORDER","applied_at":"2026-12-02T12:00:00+05:30","amount":"500.00","status":"成功","expected_attempt_count":1}],"attempts":[{"order_id":"EXAMPLE-ORDER","attempt_id":"EXAMPLE-ATTEMPT","provider":"ExamplePay","sub_order_no":"EXAMPLE-SUB","third_party_order_no":null,"channel":null,"status":"success","source_status":"成功","operator_name":null,"submitted_at":"2026-12-02T12:01:00+05:30","status_at":"2026-12-02T12:05:00+05:30","amount":"500.00","failure_reason":null}]}
```

请求字节上限 1 MiB；每批最多 200 个主单、500 条尝试，两组可以有一组为空。先发父单或父子同批，再发该主单后续尝试。一个主单可跨多批。金额用非负十进制字符串（整数最多 20 位，小数最多 8 位）或 JSON null；真实零传 `"0"`。`orders` 必填标识、申请时刻和 `expected_attempt_count`，后者为该主单已完整翻页并核实的尝试数量，真实无代付尝试传 0，未知传 null。暂不能确认的父单字段/可选明细字段可省略或传 null。`attempts` 必填 `order_id,attempt_id,status`。标准状态仅 `success,failed,pending,other`；失败重试与后续成功是不同尝试，同一 attempt 的状态更新不能另造 attempt。`submitted_at` 为源记录的提交时间，`status_at` 为有依据的该尝试状态时间，可空。

仅发送示例中的字段。不要传源响应、备注全文、会员名、会员 ID、收款人、银行卡、银行账号、钱包地址、手机号、电子邮箱、登录凭据或支付请求原文。三方和渠道保留合法业务标签原样，例如 `Arb-UPI`。含个人收款资料、长数字或联系方式的标签不展示。操作人仅使用非敏感员工业务代号。状态、失败原因只传可归类的业务结果；未经核实的自由文本不上传。失败原因支持受控代码 `INSUFFICIENT_BALANCE, CHANNEL_UNAVAILABLE, CHANNEL_LIMIT, TIMEOUT, PROVIDER_REJECTED, DUPLICATE_ORDER, RISK_REJECTED, INVALID_PAYMENT_DETAILS, PAYMENT_FAILED, CALLBACK_FAILED, CANCELLED, SYSTEM_ERROR, OTHER` 及服务端白名单中对应常用业务短语，不携带原因原文中的身份与收款信息。未知原因可用 `OTHER` 或 null，不能把未知解释成成功。

旧 AR 的「三方记录」若能核实该次代付的终态回调报告出款失败，可在 `failure_reason` 单独发送「三方回调出款失败」。接收端仅在原生 AR 凭证对应的 `source=AR`、该次 `status=failed` 且短语完全匹配时保留。该短语描述三方报告的出款结果，原有 `CALLBACK_FAILED` 继续使用原口径。源站可核实的三方订单号单独填写 `third_party_order_no`，缺号传 `null`。接收端不从自由备注或附带单号的整段原文提取字段。

## 当日封账

```json
{"version":1,"action":"seal","source":"NEWAR","country_code":"IN","platform":"MAANWIN","local_date":"2026-12-02","currency":"INR","observed_at":"2026-12-03T01:00:00Z","run_id":"00000000-0000-4000-8000-000000000001","batch_id":"00000000-0000-4000-8000-000000000003","source_order_count":1,"source_attempt_count":1,"orders_enumerated":true,"details_enumerated":true}
```

只在平台当地日结束、主单及所有明细完整翻页、所有数据批拿到匹配回执后封账。服务端使用同一快照中的去重主单数、逐单预期尝试数、该单实际去重尝试数与源端汇总再验证。源端已核实的空日可直接 seal（两个计数为 0，两个枚举标记为 true），不能将超时、无权限、列缺失、分页不完整或未回传的日子标成零。仅在 seal 回执 `complete:true` 后标记全天完成。

## 回执、重试、修订

HTTP 200 为 JSON `{"ok":true,"status":"accepted","action":"batch","run_id":"…","batch_id":"…","payload_sha256":"…","order_count":1,"attempt_count":1,"complete":false}`。批次计数等于这次请求数组长度；seal 的计数等于已核齐的全范围总数。重复同一请求返回相同各项及 `status:"unchanged"`。采集端必须核对 `ok`、status、action、两个 ID、摘要、两个计数及 `complete` 再保存上传断点。401/403 为鉴权或平台不符；409 为旧版本、同键不同数据、批次冲突或尚无法封账；413/422 为大小/字段错误。503、超时或丢失回执以相同字节重试。切勿因为 HTTP 200 就假定该日已完整。

稳定 run_id 和批次重试不增加业务记录。完整的更新版本替代旧版本后，服务端清理同一范围的旧明细，保留小型版本/回执记录防止旧批重放。批次回执确认本批已持久化。首次部分采集收到首批后即可展示，同一版本后续批次可继续补齐。若存在已展示的部分版本，更新版本在后台分批接收；只有旧版本里每个主单号和每个「主单号 + 尝试号」都已出现在更新版本，才在同一事务中切换报表。笔数相等或更多但仍缺原有标识时，继续展示旧版本。另一个更新的版本开始时，只清理尚未展示的中间版本。已封账版本继续展示直至新的整日封账核验通过，合法封账可以反映源端已确认的缩减或零记录。

同一业务日状态未变化时沿用原快照和回执。已提交的旧批原样重发只返回原回执；采集端按观察时刻保存断点，较旧回执不得覆盖较新进度。采集机可由已核实的本地缓存汇编新快照，生成修订不要求重新访问源站。
