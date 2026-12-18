# PaperReviewTool

在浏览器里阅读本地 Markdown，选中原句写下批注，再把待改内容导出为 Markdown 清单。适合逐章审阅论文、核对中英译文或整理复习笔记。批注单独保存，原文保持不变。

![PaperReviewTool 中英对照阅读界面，左侧为文档列表，中间为原文、译文和公式，右侧显示划词与整段批注](docs/preview.png)

## 快速开始

准备 Python 3.9 或更高版本和现代浏览器。服务端只用 Python 标准库，Markdown 解析器、数学公式渲染器和字体都已随仓库提供，无需安装第三方包。

**Windows** 用户可以[下载 ZIP](https://github.com/Forest-Wood/PaperReviewTool/archive/refs/heads/main.zip) 并解压，将 `examples` 文件夹拖到 `start.bat` 上试读。也可以双击 `start.bat`，再从页面选择文件或文件夹。启动脚本需要能在命令行中运行 `python`。

**命令行** 用户可以直接运行下面的命令。

```bash
git clone https://github.com/Forest-Wood/PaperReviewTool.git
cd PaperReviewTool
python server.py examples
```

如果系统使用 `python3`，请替换命令中的 `python`。可以把 `examples` 换成自己的 UTF-8 编码 `.md` 文件或目录路径。路径含空格时请加引号。省略路径会尝试重新打开上次阅读的项目。

服务仅监听 `127.0.0.1`，浏览器会自动打开。默认端口为 `8765`，若端口被占用，请以终端打印的地址为准。可用 `--port 9000` 指定起始端口，用 `--no-browser` 关闭自动打开浏览器。按 `Ctrl+C` 停止服务。

## 试着批注一段文字

1. 打开 [中英对照示例](examples/01-bilingual.md)，切换「中英对照」「仅英文」「仅中文」，或展开段落下方的原始 LaTeX。
2. 在同一段内选中「随机到达车站」，点击「添加批注」，选择标签并填写意见。按 `Ctrl+Enter` 保存，按 `Esc` 取消。遇到公式、表格或需要评论整段时，使用段落右上角的批注按钮。
3. 在右侧按章节、标签或处理状态筛选批注。点击批注卡片回到原文，修改完成后可标记为「已解决」。
4. 点击「导出清单」，选择待处理、已解决或全部批注，再复制内容、下载文件或保存到项目目录。

## 阅读模式

- **普通 Markdown** 支持递归读取文件夹、按文件名自然排序、章节大纲和跨文件搜索。可调节字号、阅读宽度和主题。
- **中英对照** 适合已有译文的文档。短文依次使用 `## English` 和 `## 中文` 两个标题。多段对照可参照示例中的 `source-block` 注释，为每段分配唯一编号。工具不会自动翻译。
- **学习笔记** 在普通 Markdown 中单独写一行 `<!-- paper-review: study -->`，即可启用页内标题跳转和提示框样式。参见 [学习笔记示例](examples/02-notes.md)。

## 数据保存位置

| 操作 | 保存位置 |
| --- | --- |
| 打开文件夹后写批注 | 所选文件夹下的 `_annotations/annotations.json` |
| 单独打开 `paper.md` 后写批注 | 文件旁的 `_annotations/paper.annotations.json` |
| 在导出窗口选择「保存到 _annotations/」 | 同一批注目录下的 `review_checklist.md`，再次保存会覆盖 |
| 记录最近打开的路径和阅读偏好 | 工具根目录的 `config.json` |

同一篇文档通过文件夹和单文件方式打开时，读取的是两份独立批注。要继续上次审阅，请沿用原来的打开方式。导出的清单包含本机路径，分享前请先检查。

## 使用提示

- 图形文件选择器依赖 Python 的 `tkinter`。如果系统未安装该组件，可在页面中输入路径，或从命令行传入路径。
- 阅读器自身可以离线使用。请仅打开可信文档，文档中引用的外部图片等资源仍可能触发网络请求。

## 第三方组件

本地静态资源包含 [Marked 12.0.2](static/vendor/Marked-LICENSE.txt) 和 [KaTeX 0.16.11](static/vendor/KaTeX-LICENSE.txt) 及其 WOFF2 字体。链接指向各组件随附的许可说明。
