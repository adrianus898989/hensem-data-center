# 采集管理的逐期凭据

入口沿用 M8「系统管理后台 → 采集管理 → 业务记录」，默认收起。原控制接口、采集频率和发送流程保持不变。面板只在展开或手动刷新时读取。

## 接口和启用条件

| 功能 | 默认行为 | 开启后调用 |
|---|---|---|
| 人工只读 | 未配置读源时返回 `recordsSnapshot:null` | `read_enabled=true` 允许经同源 Worker 调用 `{action:"overview",section:"businessRecords"}`，转到 `public.collector_control_business_records` |
| 设备写入 | 关闭时拒绝，HTTP 403 | `ingest_enabled=true` 允许已配对设备直连原 Edge 的 `reportBusinessRecords`，转到 `public.collector_control_business_report` |
| M8 侧核验 | 没有独立证据时每条 `m8` 保持 null | 仅经受控数据库核账流程调用私有 `private.collector_period_reconcile`，未提供 HTTP 写入入口 |

两项开关位于 private.collector_period_release，初始均为 false。Hensem 使用这两个数据库开关，其他项目还需要设置对应的 M8_BUSINESS_RECORDS_READ=v1 或 M8_BUSINESS_RECORDS_INGEST=v1。显式指定 v1 以外的值可额外关闭对应入口。原网关不变，普通 overview 不加载记录。

[SQL 文件](../supabase/collector-period-store.sql) 独立于自动迁移。它依赖原采集管理的设备表、任务表及 private schema 使用授权，还需要原后台的 dashboard_profiles、dashboard_actor_data_scope 和 dashboard_scope_allows。文件不预置账号、站点或设备授权，不提供定时任务，也不接触订单、消息队列和业务断点。

1. 在隔离环境核实这些依赖、函数归属和权限。公开 RPC 用调用者身份，仅服务角色可执行。两个内部函数采用固定空搜索路径，以定义者身份校验后读写，服务角色对新表没有直接读写权。六张表均启用行级安全。
2. 按已有管理台登记和真实业务归属审核 `private.collector_period_routes`。每个 task_id、platform、business 组合指定唯一 device_id、已审核的团队、国家权限组、IANA 时区、允许的群别名。BR 和 BR_PANGHU 必须分别匹配。设备、任务、平台、业务、团队、国家、时区与启用时间首次写入后不可原地改绑。enabled 和 allow_ungrouped 均默认关闭。请独立核实配置，禁止将上报内容自动转为授权。任务被原管理器移除或设备撤销时，该记录路径不可访问，历史凭据保留。重新配对或业务归属变更前先审查旧的可见范围。
3. 按需在 `private.collector_period_viewers` 绑定实际账号与精确的任务、站点及业务。后台检查代理、有效会话、IP、当前活跃 owner 身份。数据库再核 owner、原数据范围、设备及任务有效性、明确授权、当前群别名。普通操作员的采集管理编辑权限不授予金额访问权。
4. 部署前需接入原采集端独立的凭据上报和可信 M8 核账入口。分别测试授权和撤权、重复上报、空记录、群回执缺时刻以及应发时间。读写可独立撤回，关闭两个开关即可停止新上报和界面读取，保留凭据。需要单独停用某条路径时关闭该行 enabled。

## 上报

原配对设备持有原设备凭据，直连 `/functions/v1/collector-control`。同源浏览器代理拒绝该写操作。完整 JSON 请求为 `{action:"reportBusinessRecords",deviceId,snapshot}`，其中 snapshot 遵循 [v1 格式](collector-period-join.md)。单包只含一个任务的 1 至 100 条，完整请求最多 65,536 字节，按完整业务期分包。每行显式 `m8:null`，不收成员资料、原文、密钥、原群号或订单号。上报端须在生成别名前脱敏。格式检查无法证明截图、来源数字或发送记录本身真实。

- 时段是带时区的左闭右开区间，精度至微秒。快照和时段结束均不得早于启用时间 enabled_from，时段结束不得晚于快照，已确认回执不得早于时段结束。金额用分币种十进制字符串，未知保持 null。熊猫 `report_30m` 采用站点当日零点起的累计窗口，多期不可相加。
- 无群计划证据时 group、delivery、dueAt 均为空，需允许无群上报。有群证据但缺发送时刻使用 `{"status":"partial","at":null,"proof":"msg_alias","reason":null}`。页面显示“证据不全”，归入“群回执待核”。旧 AR 的确认时间标明本机收到回执。没有独立群凭据时禁止用入库结果确认发群。
- 任务、站点、业务和 periodKey 唯一定位一期，同一时段改名会冲突。各群共用来源和 M8 数据，发送按群分别保存。同一任务同一群的凭据不能跨期复用。旧快照不覆盖已有的新观察，冲突和越权整包回滚。接收事务结束前再核原任务登记，若与心跳争锁则本次让出。
- 成功返回 `{ok:true,accepted,unchanged}`，两项之和为提交行数。只确认本包凭据。遇到不明确的错误可在原上报通道重试原包，不能由此推进订单断点、重采或补发。身份失效、越权、内容冲突分别处理 401、403、409。

## M8 核验和查询

数据库核账流程提供独立的 `p_record` 与 `p_checked_at`。前者严格包含 taskId、platform、business、periodKey、zone、start、end、m8，逐项匹配已存在的时段。后者是核账时刻。只有查证时间时用 partial 标明核对，不能据此生成入库确认时间。相同凭据和同一核账时刻重复调用返回 false，旧观察不回写。没有给设备、登录用户或服务角色授予此函数执行权，当前实现不自行抓取正式订单或批次。

读接口在权限过滤后仅取最新 500 条发送目标记录，固定 `partial:true`。页面筛选限于这部分记录，不能据此断言全月齐全。没有可用路径返回 null，已授权但无数据返回空数组，真实零笔由显式数值 0 表示。报错显示失败，无凭据不填零。

## 本地验证

~~~sh
node --test --test-concurrency=1 tests/collector-control-*.test.cjs tests/collector-period-store.test.cjs tests/collector-periods.test.cjs tests/admin-navigation-performance.test.cjs tests/admin-live-bridge.test.cjs
python3 -ISB tests/collector-period-join.py
node tests/collector-periods.browser.cjs
~~~

用本地 PGlite 测试真实 SQL、关库重开及重复提交。HTTP 测试替身仅在本地模拟认证和代理，浏览器测试使用离线 Chromium。这些测试不涉及线上部署或真实凭据。
