# 第三方组件与协议来源说明

本插件以 GPL-3.0-only 发布，完整许可文本见本仓库 `LICENSE`。

## 协议参考

米家账号登录、请求签名与加解密、设备/场景接口的协议研究参考自：

- **MiHomeHub** — https://github.com/Feiyudevs/MiHomeHub （GPL-3.0-only）
  - `Services/MijiaAuth.cs`、`Services/MijiaCrypto.cs`、`Services/MijiaClient.cs`、`Services/DeviceSpecService.cs`、`Models/MijiaScene.cs`
- **Do1e/mijia-api** — https://github.com/Do1e/mijia-api （MiHomeHub 登录/签名/加解密流程的上游）

本仓库 `src/` 下的 JavaScript 为独立重写实现，未直接复制 C# 源文件。涉及私有接口，仅供个人学习与自用，与小米科技无隶属关系。

## npm 依赖（安装时由 npm 依 `package.json` 的 `dependencies` 解析）

- **qrcode** 1.5.4 — MIT — 生成登录二维码 PNG
  - 依赖 pngjs（MIT）、dijkstrajs（MIT）
