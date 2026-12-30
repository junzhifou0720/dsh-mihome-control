# 米家设备控制（dsh-mihome）

让模型通过小米米家云端控制普通设备的 DSH 插件。协议是 MiHomeHub（GPL-3.0）中 MijiaAuth / MijiaCrypto / MijiaClient 的独立 JavaScript 重写，属于非官方私有接口。

## 支持范围

- 灯：开关、亮度、色温等（经 MIoT 规格解析）
- 开关 / 插座：开关等
- 空调、风扇、窗帘、电热毯等具有标准 MIoT 规格的设备
- 手动场景：列出并一键执行
- 不包含摄像头、音箱、穿戴、路由器、门锁等特殊设备

## 登录（在设置面板由用户完成）

1. 打开 DSH 的 **设置 → 米家设备**
2. 点击「获取登录二维码」，页面显示二维码（约 2 分钟有效）
3. 用米家 App 扫码并在手机上确认；页面每 2 秒自动查询状态，成功后自动显示「已登录」
4. 已登录后显示账号 ID 与凭证到期时间，可点「刷新状态」或「退出登录」（退出需二次确认）

登录凭证保存在 `%DSH_HOME%\mihome\auth.json`（默认 `~/.dsh/mihome/auth.json`），支持用 passToken 自动续期。**登录、退出都不作为模型工具暴露**；模型只能看到下面 5 个设备/场景工具。未登录时设备工具返回提示，让用户去设置页面扫码。

## 模型工具

| 工具 | 用途 |
| --- | --- |
| `mihome_list_devices` | 列出普通设备（可按家庭/房间/在线筛选） |
| `mihome_get_device` | 读取设备状态与可写属性（`verbose` 看全部规格属性） |
| `mihome_set_property` | 写入属性：如 `on=true`、`brightness=60`、`color-temperature=4000`、`heat-level=2` |
| `mihome_list_scenes` | 列出手动场景 |
| `mihome_run_scene` | 执行手动场景 |

## 限制

- 只支持中国大陆区域的米家账号（接口固定 CN / api.mijia.tech）。
- 私有接口可能随米家 App 更新变化；设备离线或规格缺失时无法读取状态。
- 云端属性回读有约 0.5~2 秒延迟，`mihome_set_property` 会自动短轮询回读。
- 仅普通设备；摄像头实时画面、小爱音箱曲目等未实现。
