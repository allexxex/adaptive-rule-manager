# 自适应规则管理器

Windows x64 本机工具，用于查看 Clash Verge Adaptive 的连接记录、管理永久或限时规则、比较直连与代理的 TLS 延迟。它与 [Clash 客户端](https://github.com/allexxex/clash-verge-adaptive)、[自适应订阅服务](https://github.com/allexxex/adaptive-subscription)分别开发和发布。

## 快速开始

1. 从 [管理器发布页](https://github.com/allexxex/adaptive-rule-manager/releases) 下载并完整解压 Windows x64 便携包。另从 [客户端发布页](https://github.com/allexxex/clash-verge-adaptive/releases) 获取 Clash Verge Adaptive 0.1.0 安装版或便携版。管理器要求 **manager protocol 2**，旧 `0.1.0-rc.3-rules.2` 不含此接口。
2. 启动一个配套客户端，进入“自适应分流”，选择节点并确认启用。运行 `自适应规则管理器.exe`，等右上角显示“已连接 · 自适应已启用”。
3. 用目标程序新建一次连接。在“连接记录”搜索域名或程序，点开记录查看可用的程序路径、PID 和上次出口。勾选“同时测试直连”再点“测试访问延迟”，可比较直连和代理的 TCP 建连与 TLS 握手耗时。直连会让目标看到本机直连出口地址。
4. 点“为此目标设置规则”，选择“直连”或“代理”。只想改当前程序时，在“发起程序”选该程序并确认显示“仅本机”。点“保存规则”后重新连接验证。可用“撤销上次修改”，也可在“手动规则”中修改或删除。

## 启动配套客户端

管理器可单独存放。若客户端已经运行，管理器会自动连接。需要从管理器启动时，点“打开配套客户端”。

- **安装版**支持 Windows x64 全机安装。按钮只读取该产品的 64 位系统安装记录，核对产品、发布者、主程序名、本机安装目录和配套内核。支持安装向导指定的本地固定磁盘目录。无法识别时，请从开始菜单启动客户端。
- **便携版**可直接手动启动。要使用上述按钮，请把管理器 EXE 放在配套便携目录，保留 `portable.flag` 和 `verge-mihomo-adaptive.exe`。优先打开同目录的 `clash-verge-adaptive.exe`，缺少时兼容 `Clash Verge Adaptive.exe`。有便携标记时不会切换到安装版。两种模式都不搜索 PATH。

## 手动规则和订阅

新增规则默认永久保存。只有明确选择期限才会到期。管理器只调整自适应模式下新建的 TCP MATCH 连接。固定规则优先。精确域名、具体端口、所有程序、永久规则可成为 TCP 订阅候选。其余规则仅本机生效。共享覆盖优先于本机规则。

要保存订阅候选，在配套客户端“自适应分流”下的“本地规则发布器”点击“开启本机服务”，再点“打开管理页”。在“发布设置”核对并授权当前环境。开启本机服务不会自动上传。跨设备同步需配置本人专属的网站地址与读写密钥、上传规则，再在其他设备更新订阅。管理器不接收机场订阅，不保存云账户密码，也不上传连接历史或程序路径。原订阅导入和定时更新由配套客户端与服务负责。详见 [使用说明](使用说明.txt)。

每次点击“打开订阅发布设置”，管理器都会向本机内核重新请求入口。正式版内核签发的入口只能使用一次，60 秒后失效。请从按钮重新打开，避免复制或分享地址。便携版现有的 `admin.url` 快捷方式可独立使用。

## 独立构建

需要 Windows x64、PowerShell 7、Go 1.26.12、MinGW x64 `windres`。Node 26 用于 JavaScript 和联调测试。首次下载依赖需要网络。构建不要求相邻 Clash 源码，不构建或替换任何客户端内核。

```powershell
./Build.ps1 -Go C:/toolchains/go/bin/go.exe -Windres C:/toolchains/mingw/bin/windres.exe
./Test.ps1 -Go C:/toolchains/go/bin/go.exe -Node C:/toolchains/node/node.exe
./Package.ps1 -Go C:/toolchains/go/bin/go.exe -Windres C:/toolchains/mingw/bin/windres.exe -Node C:/toolchains/node/node.exe
```

工具在 PATH 时可省略对应参数。Build.ps1 生成 `build/manager.exe`。Package.ps1 从独立临时目录构建，校验文件清单、解压运行并测试成功后输出便携 ZIP 和 SHA-256。重复打包请指定新的 `-OutputDirectory`。默认限制 Go 并行数为 2、内存目标为 512 MiB。应用版本见 `VERSION`。

## 隔离联调

先从客户端源码单独构建兼容内核，再显式指定其路径。打包时可用相同参数对解压后的程序执行联调。

```powershell
./Test.ps1 -Go C:/toolchains/go/bin/go.exe -Core C:/test-builds/verge-mihomo-adaptive.exe
./Package.ps1 -Core C:/test-builds/verge-mihomo-adaptive.exe -OutputDirectory ./build/verified
```

测试使用随机命名管道、独立临时配置和本机模拟 HTTP/TLS/DNS，关闭 TUN。管理器通过 `--pipe` 仅连接本次测试内核，不自动操作日用客户端。测试产物留在 `build/`，可能含短期测试凭据和本机路径，不进入发布包。

无 `-Core` 的测试覆盖本机会话和命名管道、永久默认值、发布范围、表单处理和冲突恢复。安装版和便携版查找测试使用模拟注册表值及临时文件，不启动客户端。如果已构建管理器，还会用模拟管道验证实际 EXE 的版本、资源、导出和协议切换。CI 使用这一模式。

指定 `-Core` 后，测试在本机创建独立发布器和模拟代理，保存精确域名规则、切换出口、撤销及删除，核对新连接的实际出口，并逐条验证直连、代理和 Shadowrocket 三份发布文件。另用进程、子域名、所有端口、限时和 IP 五类本机规则验证发布边界。测试不需要真实机场、云账户或公网节点。

完整联调使用支持一次性管理入口的正式版内核。测试会分别核验新票登录、无会话重放被拒绝、再次打开、便携快捷方式兼容性和导出边界。若要验证未使用的票据自然到期，请在运行前设置 `$env:MANAGER_VERIFY_TICKET_EXPIRY = '1'`，测试将额外等待 61 秒。

源码与许可证见 [SOURCE.md](SOURCE.md) 和 [LICENSE](LICENSE)。
