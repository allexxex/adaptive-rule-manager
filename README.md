# 自适应规则管理器

Windows x64 便携版。用户操作见 [使用说明](使用说明.txt)。交付的源码包中，三个项目位于同一目录。管理器通过配套内核的本机 Windows 命名管道读写规则。桌面客户端会为具体配置和节点生成作用域。

## 重新构建

使用 PowerShell 7、Go 1.26.12、LLVM MinGW x64 windres 和 Node 26。依赖未缓存时需联网获取。在源码包的 adaptive-rule-manager 目录执行以下命令。

```powershell
./Build.ps1
```

可传入 -Go、-Windres 的绝对路径和 -Core 源码目录。仅构建管理器使用 -ManagerOnly。脚本从原始图标绘制代码生成 Windows 资源，编译内嵌界面，并构建带 with_gvisor 的内核。产物在 build。管理器改名为「自适应规则管理器.exe」后，与 verge-mihomo-adaptive.exe、Clash Verge Adaptive.exe、portable.flag 和 resources 放在同一可写目录。请在新的便携目录验证。

桌面客户端的编译步骤在 [桌面构建文档](../clash-verge-adaptive/docs/shadowrocket-subscription.md) 的 Build and review 一节。需要 MSVC x64、Windows SDK、Rust、pnpm 及上游资源。在编译客户端前，将上一步构建的内核复制到客户端 src-tauri/sidecar/verge-mihomo-adaptive-x86_64-pc-windows-msvc.exe。地理数据库可取自配套 Windows 包的 resources。桌面构建时使用 split-desktop。源码包不含依赖缓存、第三方工具链或个人配置。

## 本机集成测试

关闭其他测试用 Adaptive 实例，保留日用客户端的设置。测试使用本机回环地址、独立配置、临时证书和模拟代理，不需要用户订阅。先运行以下命令可单独检查内核。

```powershell
$env:MANAGER_GO = (Get-Command go.exe).Source
node test/integration.mjs build/verge-mihomo-adaptive.exe
```

也可以在同一目录运行下列脚本同时检查管理器。它在集成测试结束前运行一次桌面接口测试。临时目录可能含模拟环境的短期密钥或本机程序路径，不随软件分发。

```powershell
$env:MANAGER_GO = (Get-Command go.exe).Source
./test/Run-Both.ps1
```

管理器窗口每次启动绑定本机随机端口，认证信息保存在页面会话内。正式运行无需测试参数。若历史文件损坏，内核保留原文件并提示用户，重置前应先在客户端关闭时备份。手动规则单独保存。版本或节点不匹配会拒绝写入。
