# Super Kanban 质量审查

本页说明开发预览的复测方法与覆盖范围。正式版以 [发布记录](https://github.com/topmindspace/dsh-super-kanban/releases) 和市场索引为准。同版号的测试包可能来自不同源码，安装前请核对本次构建的摘要。

## 按目的选择入口

| 读者 | 先看什么 | 需要核对什么 |
| --- | --- | --- |
| 用户 | [日常使用](WORKFLOWS.md) · [双端选择](WORKSPACE.md) | 来源、目标项目、备份类型和当前宿主 |
| 贡献者 | [开发指南](DEVELOPMENT.md) · [架构](ARCHITECTURE.md) | 所改模块、原有数据兼容和双端交互 |
| 安全审查者 | [安全策略](../SECURITY.md) · [接口契约](CONTRACT.md) | 宿主权限、文件边界、模型请求和恢复事务 |
| 发布者 | [发布清单](RELEASE.md) · [市场索引](MARKET.md) | 包内容、真实安装、公开验包和索引顺序 |

## 可重复验证

在独立检出目录按[开发指南](DEVELOPMENT.md)安装浏览器和轻应用构建依赖。默认测试使用临时看板与合成会话，不应指向正在使用的个人资料。

```sh
npm run check:preview
npm test --prefix tests/browser
node platform/tests/browser.mjs
node platform/tests/cross-host.mjs
```

| 场景 | 核验要点 | 复测入口 |
| --- | --- | --- |
| 宿主权限 | DSH 拒绝非所有者，轻应用缺少回环保护则停止启动，未授权命令不可用 | `tests/host-entry.test.mjs`、`platform/tests/minimax.test.mjs` |
| 恢复和回收站 | 输入变化、跨窗冲突和批次不完整时停止，关联关系可恢复 | `tests/board-boundaries.test.mjs`、`tests/batch-recovery-durability.test.mjs` |
| 传包和文件 | 重放、暂停、写锁冲突、异步打包中途改动及交付副本回滚 | `tests/paired-sync.test.mjs`、`tests/board-package.test.mjs`、`tests/delivery-files.test.mjs` |
| 会话和研判 | 截断日志、多帧边界、来源变化、预算与验收分离 | `tests/sessions.test.mjs`、[多日回放](REPLAY.md) |
| 界面 | 两种语言、深浅色、320 像素窄屏、归档撤销和单侧缺失的同步预览 | `node tests/browser/run.mjs --list` 查看场景 |

## 发布前另验

真实 DSH 和 MiniMax Code 客户端各自安装、升级、重启与回退。用专用测试数据检查登录、授权撤回、跨日休眠、Windows 缩放、剪贴板和大文件空间不足。跨设备手动传包需核对两台设备的序号、重放拒绝和冲突选择。模拟模型不能衡量线上模型准确率，模拟回环保护不能证明特定桌面版本的运行时配置。公开分发前按发版清单单独记录这些结果。
