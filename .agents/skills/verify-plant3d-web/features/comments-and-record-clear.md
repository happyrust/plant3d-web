# 评论往复与清空确认记录

每条批注下有讨论区，可以发评论、回复某条评论、改自己的评论、删自己的评论。校审人员还可以在「审核档案」里把自己在当前节点的确认记录一次清空。

## Sub-features

- `comment-reply` 回复一条评论，回复记着它回的是哪一条。
- `comment-reply-after-reopen` 重新打开后，回复仍显示它回的是哪一条。
- `comment-edit-after-reopen` 重新打开后编辑评论，接口和页面都是新内容。
- `comment-delete-after-reopen` 重新打开后删除评论，该条从页面和接口中消失。
- `records-clear` 清空本人在当前节点的确认记录。

## How to get to it (user POV)

- 在批注表格里展开一条批注的详情，往下是「讨论与处理」。在输入框写内容，点「发表」。
- 每条评论下方有「回复」。自己发的评论还有「编辑」「删除」。
- 校审面板底部的「审核档案」里有「导出」和「清空」。点「清空」会先弹确认框。

## Driving it with verify.mjs

Preconditions:

- `doctor` 退出码为 0，后端是联调后端。
- 用例会建一张单、写评论和确认记录，命令必须带 `--allow-writes`。

- **整条跑。** 执行 `node .agents/skills/verify-plant3d-web/scripts/verify.mjs drive supplement comments --allow-writes`。输出里 C1 到 C5 逐条给出结论。本机约 1.5 分钟。
- **C1 回复。** 校对在模型上点选建一条文字批注并确认，发一条评论，点这条评论的「回复」再发一条。两次 `POST /api/review/comments` 都返回 200，第二次的请求体带 `replyToId`。`GET /api/review/comments/by-annotation/{annotation_id}` 读回 2 条，回复的 `replyToId` 指向第一条。页面上回复带着「回复 JH:」和被回复的内容。
- **C3 重开后的回复关系。** 换一个浏览器会话重新打开，展开批注详情。两条评论都在，回复仍带着「回复 JH:」。
- **C4 重开后编辑。** 点第一条的「编辑」，改内容，点「保存」。`PATCH /api/review/comments/item/{comment_id}` 返回 200，接口读回是新内容，页面也应显示新内容。
- **C5 重开后删除。** 点回复的「删除」。`DELETE /api/review/comments/item/{comment_id}` 返回 200，该条从页面消失，接口读回剩 1 条。
- **C2 清空确认记录。** 在「审核档案」点「清空」并接受确认框。`DELETE /api/review/records/clear-task/{task_id}` 返回 200，页面提示「已清空当前节点本人的确认记录，其他节点历史保留」，`GET /api/review/records/by-task/{task_id}` 读回的记录从 1 条变成 0 条。
- **证明。** 证据在 `<序号>-supplement-comments/`：`result.json`、`stdout.log` 和四张截图。`result.json` 的 `notes` 里记着弹过的确认框文字，以及编辑后新内容过了几秒才出现在页面上。

## Gotchas

- 2026-12-01 在主干 `e6d25fc8`、联调后端 0.1.56 上，C4 不通过，是产品的问题（#229）。编辑请求成功，接口里已是新内容，但讨论区还显示旧内容，也没有「已编辑」标记。报告里 11 月 30 日的编辑是在发表评论的同一个会话里做的，没有经过重新打开。
- 评论列表接口返回的 `id` 是 `String("comment-…")` 的写法，`replyToId` 是不带包裹的编号。这是后端为了和旧端保持一致有意保留的，读回比对时要先去掉包裹。
- 删除评论没有二次确认，点了就删。清空确认记录有确认框，脚本自动接受。
- 「清空」只清本人在当前节点的确认记录。其他节点、其他人的记录保留，这条配方没有造多节点的记录来验证这一点。
- 清空之后这条批注从表格里消失，所以清空放在最后一步。
