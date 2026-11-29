# 智账头像 v1

手工矢量设计：深绿色背景、米白账本、浅绿背页和金色勾选。图形保留圆形裁切安全区，与现有智账界面配色一致。

- `wisebook-avatar-v1-512.png`：512 × 512，PNG，建议用于平台头像上传。
- `wisebook-avatar-v1-1024.png`：1024 × 1024，高清 PNG。
- `wisebook-avatar-v1.svg`：可编辑矢量原稿。
- `wisebook-avatar-v1-circle-preview.png`：圆形裁切效果展示；上传使用方形原图。

背景 `#183F32`，账本 `#F7F5EA`，背页 `#82A88D`，勾选 `#D8AE60`。文件均已检查，不包含文字或透明外边缘，512 PNG 约 14 KB；平台具体上传限制以当前表单为准。

重建脚本：`scripts/build-brand-avatar.mjs`，依赖 sharp，通过 `WISEBOOK_IMAGE_DEPENDENCIES` 指向包含 sharp 的 node_modules 目录。
