/**
 * 「kojo 语法全表」附录（TUT-2 2026-10-16；2026-12-05 kojo1 退场后收成 2.0 单册）。
 *
 * 教程讲"为什么这样写"，这张表只回答三件事：这个字面怎么写、它编译成什么、
 * 写错了屏上出哪句提示。形态参考 era 系引擎中文文档的「分组参考页 + 索引」，
 * 但内容**只收本编辑器现行实现的写法**——文档里有而代码没有的一律不列。
 *
 * 旧 kojo1（`.kojo1`）那十三张表随语言一起删除：表存在的意义是"照着字面写得对"，
 * 而那个写法今天已经写不出来了，留着只会把读者带回一条死路。现在剩六张 2.0 表：
 * 锚点 / 调度 / 声明 / 等待 / 迁移口径 / 符号。
 *
 * **自证**：附录各节由 `tests/tutorial.test.ts` 与
 * `tests/tutorial-content-kojo2.test.ts` 守着结构（无圈码、段落非空、样例可解析）；
 * 字面与实现的对账在 2.0 各自的单测里，表与代码不一致时先红的是测试，不是读者。
 */

import type { Tutorial, TutorialSection } from './tutorial-content';
import {
  SEC_KOJO2_ANCHORS,
  SEC_KOJO2_DECLS,
  SEC_KOJO2_DISPATCH,
  SEC_KOJO2_MIGRATION,
  SEC_KOJO2_SYMBOLS,
  SEC_KOJO2_WAIT,
} from './tutorial-reference-kojo2';

/** 图例：不列写法，只教怎么读这张表 */
const SEC_HOW_TO_READ: TutorialSection = {
  heading: '这张表怎么读',
  paragraphs: [
    '教程讲「为什么这样写」，这张表只回答三件事：字面怎么写、编译成什么、写错了屏上出哪句提示。教程里讲过的这里也收，但只给条目不给讲解——要理解回教程，要查字面留在这里。',
    '表里的尖括号是**要你替换的部分**：`# 机 <事件>` 的意思是把尖括号整块换成事件名，其余一字不动。产物名字里的 `{n}` `{t}` `{i}` 是占位：`{n}` 是角色编号，`{t}` 是家族名段，`{i}` 是时机编号。',
    '缩进只认四个空格一级。Tab 只允许出现在 `@原生` 的块体里；别处用 Tab 直接报错。',
    '提示原文一律照屏上原样抄，不改字。你在校验面板里看到什么，这里就是什么，可以直接拿它对着查。',
  ],
};

/** 内容件按「」写标题；目录条目直接用标题字面，这里剥掉书名号，屏上不留两层装饰 */
const unquote = (s: TutorialSection): TutorialSection => ({
  ...s,
  heading: s.heading.replace(/^「/u, '').replace(/」$/u, ''),
});

/** 目录顺序 = 数据顺序：先查行首与调度，再查声明与等待，最后查迁移口径与符号 */
const SECTIONS: TutorialSection[] = [
  SEC_HOW_TO_READ,
  unquote(SEC_KOJO2_ANCHORS),
  unquote(SEC_KOJO2_DISPATCH),
  unquote(SEC_KOJO2_DECLS),
  unquote(SEC_KOJO2_WAIT),
  unquote(SEC_KOJO2_MIGRATION),
  unquote(SEC_KOJO2_SYMBOLS),
];

export const REFERENCE_TUTORIAL: Tutorial = {
  id: 'reference',
  title: 'kojo 语法全表（附录）',
  lead: '六张表查 `.kojo` 的 2.0 写法：怎么写、撞上时屏上出哪句原话。查字面用这张表，学写法回「Kojo 2.0 语言教程」。',
  sections: SECTIONS,
};
