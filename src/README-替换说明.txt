脆皮黄油：声音 + 脱落 + 拖拽版

本包提供完整 src 源码文件：
- main.js
- interaction.js
- waxCrack.js
- waxSystem.js
- butter.js
- scene.js
- style.css
- sound.js（新增）

替换方法：将本目录全部文件复制到项目 src 文件夹，覆盖同名文件，并保留新增的 sound.js。

交互：
1. 鼠标/手指按住黄油并移动：持续挤压，按移动路径累积脆皮损伤。
2. 松开：黄油回弹，并播放回弹音效。
3. 脆皮先整片翘起，再有小碎片脱落。
4. Shift + 点击黄油：重置脆皮和黄油。
5. 未按压时仍可使用鼠标拖动旋转视角。

说明：需要保留原项目 index.html 和 package.json；运行方式仍为 npm run dev。浏览器首次按压后才允许播放声音。
