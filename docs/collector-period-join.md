# 采集管理的逐期离线核对

仅在本地使用脱敏文件。不会登录、调用服务、修改订单或发送群消息。由有权核账的人员提供同范围的 M8 独立凭据，工具校验格式与匹配关系，无法验证文件来源或回执真实性。

~~~sh
python3 -ISB scripts/collector-period-join.py records.v1.json --m8 m8.v1.json --out joined.v1.json
python3 -ISB tests/collector-period-join.py
~~~

## 合成示例

采集侧记录的 m8 必须为 null。以下是已取得群回执的单一期次。

~~~json
{"version":1,"asOf":"2027-01-02T09:40:00Z","partial":true,"records":[
  {"taskId":"ar","platform":"TEST_A","business":"deposit_created","periodKey":"20270102-1500","zone":"Asia/Kolkata","start":"2027-01-02T14:30:00+05:30","end":"2027-01-02T15:00:00+05:30","group":"IN_A","dueAt":"2027-01-02T15:05:00+05:30","source":{"count":5,"amounts":{"INR":"625.25"}},"m8":null,"delivery":{"status":"confirmed","at":"2027-01-02T09:36:05Z","proof":"sent_01","reason":null}}
]}
~~~

M8 侧每期至多一份核账凭据。以下仅确认该期 4 笔，展示时保留差异。

~~~json
{"version":1,"asOf":"2027-01-02T09:41:00Z","partial":true,"records":[
  {"taskId":"ar","platform":"TEST_A","business":"deposit_created","periodKey":"20270102-1500","zone":"Asia/Kolkata","start":"2027-01-02T09:00:00Z","end":"2027-01-02T09:30:00Z","m8":{"status":"partial","at":"2027-01-02T09:34:30Z","proof":"ack_01","reason":null,"count":4,"amounts":{"INR":"525.25"}}}
]}
~~~

## 结果与边界

- 输出沿用采集侧结构，逐期填入独立 m8。省略 --m8 或某期无凭据均保留 null。asOf 取两个快照中较晚的时刻，每份文件的观察时间不得晚于自身快照。任一输入标明 partial，输出同样标明。此标记只描述快照范围，逐期还需查看证据。
- 按任务、平台、业务、期次、IANA 时区和左闭右开的起止时刻精确匹配。源文件按群分行，同一业务期的统计只计一次。完全相同的行自动去重。冲突行、M8 越界、同一期跨群共用确认凭据、缺少确认时间或凭据均拒绝整份文件。
- 无群时 group、dueAt 和 delivery 都填 null。事件预警可单独省去应发时间值，仍保留 dueAt 字段。失败记录要有时间和固定原因码，原因未知用 unknown。未知笔数或金额使用 null，金额按币种保留十进制字符串，禁止折算或合计不同币种。
- 输入为 UTF-8 本地常规文件，每份最多 2 MiB 和 500 行记录。超出时按完整业务期分卷并标 partial。禁止使用真实群号、令牌、单号、会员资料和原始错误文本。只允许约定字段和短别名，格式校验不能代替脱敏。
- 输出仅创建新文件，权限 0600。校验失败或文件已存在时退出码为 2，保留原文件。调用方只能在退出码为 0 时读取本次结果。
