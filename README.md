# dsh-mihome-control

DSH（DeepSeek Harness）插件：让模型控制米家普通设备。通过米家 App 扫码登录小米账号，经小米云私有接口读写 MIoT 设备属性、执行手动场景。不包含摄像头等特殊设备。

账号登录由用户在 DSH 的 **设置 → 米家设备** 页面自己完成；模型只能看到 5 个设备/场景控制工具，不参与登录。

> 非官方插件，与小米科技无隶属关系。使用米家云端私有接口，可能随米家 App 更新而失效；协议参考自 MiHomeHub 与 Do1e/mijia-api，见 [`THIRD-PARTY-NOTICES.md`](./THIRD-PARTY-NOTICES.md)。

## 安装

要求：Node.js >= 22.19、DSH ^0.4.0-rc.1（与 `package.json` 的 `engines` 一致）。

从 GitHub 安装：

```bash
npx @deepseek-ai/dsh plugin --profile <profile> add github:junzhifou0720/dsh-mihome-control
```

Gitee 镜像：<https://gitee.com/junzhifou0720/dsh-mihome-control>（安装仍用上面的 GitHub 源）。

本地目录安装（开发/自用）：

```bash
npm install
```

然后在 DSH 的 **插件 → 添加插件** 里选择本目录。本插件依赖 `qrcode`（见 `package.json` 的 `dependencies`）；通过 DSH 插件管理器安装时会随包解析依赖，本地目录使用时请先执行 `npm install`。

## 使用

1. 安装并启用插件后，打开 **设置 → 米家设备**，点「获取登录二维码」。
2. 用米家 App 扫描页面上的二维码，并在手机上确认。页面自动检测登录状态，不需要手动确认。
3. 已登录后可在此页刷新状态或退出登录。
4. 对模型说「打开客厅灯」「把客厅灯亮度调到 60」「米家有哪些设备」即可。

未登录时模型调用设备工具会提示用户到「设置 → 米家设备」扫码登录。

命令行版本（调试/手动登录用，模型不使用）：

```bash
node bin/mihome-cli.mjs status
node bin/mihome-cli.mjs devices
node bin/mihome-cli.mjs device 客厅灯
node bin/mihome-cli.mjs set 客厅灯 on true
node bin/mihome-cli.mjs login --qr ./login-qr.png
```

## 模型工具（5 个）

| 工具 | 用途 |
| --- | --- |
| `mihome_list_devices` | 列出普通设备（可按家庭/房间/在线筛选） |
| `mihome_get_device` | 读取设备状态与可写属性（`verbose` 看全部规格属性） |
| `mihome_set_property` | 写入属性：如 `on=true`、`brightness=60`、`color-temperature=4000`、`heat-level=2` |
| `mihome_list_scenes` | 列出手动场景 |
| `mihome_run_scene` | 执行手动场景 |

登录/退出不暴露为模型工具；设置在 Client half 的设置页里，Host 通过 `/mihome-plugin/*` 路由提供状态、二维码、启动登录、退出四个接口。

## 文件

- `index.js`：DSH Host 插件入口与 5 个模型工具
- `client.js`：Client half，「设置 → 米家设备」页面
- `src/ui-routes.js`：设置页调用的 Host HTTP 路由
- `src/crypto.js`：nonce / signedNonce / RC4 / SHA1 签名
- `src/mijia-auth.js`：Passport 扫码登录与 passToken 续期
- `src/mijia-client.js`：api.mijia.tech/app 客户端
- `src/spec.js`：MIoT 规格拉取（云端 + miot-spec.org 回退）与归一化
- `src/service.js`：设备名解析、状态读取、属性写入、场景执行
- `src/login-manager.js`：设置页使用的二维码登录状态机
- `bin/mihome-cli.mjs`：命令行调试工具
- `docs/DETAIL.md`：插件详情页
- `tests/core.test.mjs`：核心逻辑单元测试（`node --test tests/core.test.mjs`）

## 数据与凭证

- 默认凭证文件：`%DSH_HOME%\mihome\auth.json`（未设置 `DSH_HOME` 时为 `~/.dsh/mihome/auth.json`，Windows 下通常位于 `%USERPROFILE%\.dsh\mihome\auth.json`）；可用环境变量 `DSH_MIHOME_AUTH_FILE` 覆盖。登录二维码 `login-qr.png` 存放在同目录。
- 凭证包含 `serviceToken`、`passToken`、`ssecurity` 等，等同于账号访问权限，请勿分享，也不要提交到版本库。
- 在设置页点「退出登录」并确认，或在 CLI 执行 `logout`，会删除本地凭证。
- 设备列表、设备状态与场景数据仅在本机通过插件请求发往小米云；本插件不向第三方上传用户数据。

## 许可证

GPL-3.0-only，完整文本见 [`LICENSE`](./LICENSE)。协议参考自 MiHomeHub 与 Do1e/mijia-api，详见 [`THIRD-PARTY-NOTICES.md`](./THIRD-PARTY-NOTICES.md)。
