### 中文

- 价目表按可用高度和每行的实际内容分页，减少底部留白。筛选结果较少时，窗口随内容收紧。
- 翻页时窗口高度和列宽保持稳定。缓存写入有效期移到对应的列表头，方便对照短期和长效写入价格。
- 本次补丁仅调整排版，模型单价和计费规则保持不变。

### English

- Price tables now fit the available space and account for rows with multiple lines. Shorter results open in a compact window.
- The window height and column widths stay steady as you turn pages. Cache write durations now appear in their column headings for easier comparison.
- This patch changes the layout only. Model prices and billing rules are unchanged.

### Windows x64

- 安装版 / Setup `gpt-shirotide-2.2.1-setup-x64.exe`
- 便携版 / Portable `gpt-shirotide-2.2.1-portable-x64.exe`
- 校验文件 / SHA-256 `SHA256SUMS-v2.2.1.txt`

安装版和便携版均未进行 Windows 代码签名。下载后请核对 SHA-256。请使用独立安装目录，避免在包含个人文件的目录运行旧版卸载器。

Both builds are unsigned. Verify the SHA-256 digest after downloading. Use a dedicated installation folder. Avoid running older uninstallers in folders that contain personal files.
