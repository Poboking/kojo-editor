/**
 * eraTW 变量字典（`VariableSchema`）——**由游戏数据文件驱动**（不硬编码索引表）。
 *
 * 数据来源（均取自当前打开的工程目录，随版本 / 汉化 / 魔改自动跟随）：
 * - 名称表（主表）：`CSV/{变量名}.csv`（`编号,名称[,注释]` 行格式）：
 *   `CFLAG.csv`（`2,好感度` / `4,信頼度` …）、`Talent.csv`（`3,恋慕` …）、`Abl.csv`…
 * - **追加名表**：`CSV/{变量名}.als`（与 `.csv` **同一套行格式**，见下"追加名表"一节）：
 *   汉化 / 魔改版在同名 `.als` 里给同一编号补**别名**（`TCVAR.als:145 = 泥酔`，而
 *   `TCVAR.csv:145 = 烂醉`；`ex.als:1 = Ｖ绝顶`，而 `ex.csv:1 = Ｖ絶頂`）。作者写口上时
 *   抄的是游戏界面显示的 `.als` 名 ⇒ 不读 `.als`，这些具名索引在字典里天然查无。
 * - **市场字典包追加名表**（KM-15，第三轮）：已装字典包（`kind === 'dict-pack'`）的
 *   `files/` 目录（`LoadVariableSchemaOptions.marketAppendDirs`）——里面**一律按追加名表**
 *   并入（主表仍只认游戏 CSV 目录，见下"市场字典包"一节）。
 * - **作者自定名表**（FT-1）：整棵 ERB 子树内 `*.ERH` 的具名常量声明（`#DIM CONST NAME = 1101` /
 *   `#DEFINE NAME 0`）——口上作者自定义的符号名不住在 CSV 里，只住在 `.ERH`；引擎把它们
 *   当**全局变量**装（`IdentifierDictionary.cs:436-444`，键只有名字），`族头:NAME` 走的是
 *   "索引位是表达式"的求值路 ⇒ 收进字典 = 复刻引擎的可见性（详见下方"作者自定名表"注释）。
 * - 汉化词典：`plugins/tw_csv_chs.xml`（游戏自带 JP→CN 名词典，形如
 *   `<p><k>日文</k><v>中文</v></p>`；引擎 `SYSTEM.ERB` 经 `MAP_FROMXML` 装为
 *   `CSV_MAP`，游戏 UI 的名称汉化就靠它）——**叠加在名称表之上**：索引级名称
 *   `信頼度` → `信赖度`；词典查不到则回落名称表原文（**绝不猜**）。
 *   同一份词典另有**公开查询面** `slotCn(族头, 原名) → 中文名 | undefined`（ZH-N 批），
 *   供预览 / 升糖侧把"日文槽名"换成中文——查不到 `undefined`，**不回落原文冒充命中**。
 *
 * 家族级名称（`lookup('CFLAG')` 无索引）：游戏目录**没有**机读的「家族→中文」表，
 * 故取适配器内置策展常量 `FAMILY_LABELS`（取值口径见其注释）；族头可写的中文别名
 * 见 `FAMILY_ALIASES`，其**全覆盖闸的分母**是 `ENGINE_FAMILIES`（引擎族全集，
 * 漏族即报红；不登记的族必须在 `FAMILY_ALIAS_EXCLUSIONS` 留名给理由）。
 *
 * 解析策略（宽容）：
 * - 跳过 `;` 开头注释行与空行；行首非数字的不收录；
 * - 第三个字段（注释）不进入名称；名称取第二个字段原文（日文/中文均可）；
 * - 同时建立**名称 → 编号**反向表（`lookup('TALENT', '恋慕')` 双向可用）；
 * - 同一编号/名称的**首个定义优先**（与引擎 CSV 加载顺序语义一致）。
 *
 * 追加名表（`*.als`）与**市场字典包**（KM-15，第三轮）的**合并口径 = 只并集、不覆盖**：
 * 先按目录扫全部 `.csv` 建表，再把 `.als` 与市场名表**逐个并入同一张表**，沿用同一条
 * "首个定义优先" ⇒ ①`byIndex` 里 CSV 已定义的编号**逐字不变**（追加层只补 CSV
 * 没有的编号）；②`byName` 只**新增**名称键（同名的既有编号不改）。
 * 为什么不能让 `.als` 覆盖 `.csv`：`byIndex` 是悬停描述与**降糖产物**
 * （`nameAt(族, 编号) → 名称`）的唯一来源，改一个编号的名称 = 改所有人已有产物的
 * 字面；而 `.als` 的价值全在"这个名字也合法"（`byName`），一条都不需要覆盖。
 * 游戏自带工具 `tool/Generate_ERH.py` 实测同一口径（先 CSV 后 ALS，
 * 撞名时打印"保留旧值"），本并不另立标准。
 *
 * **来源层（ALS-R1）**：三层数据源在条目上如实标注（契约字段 `VariableInfo.source`）——
 * `.csv` → `'primary'`、`.als`（与市场字典包名表，KM-15）→ `'append'`、
 * `.ERH` 具名常量 → `'const'`，
 * 按"键第一次落地"的那一轮记源（与"首个定义优先"同一裁决）。本包只**标源**、
 * 不裁决归属：族归属如何分层由消费方（`kojo-sugar` 的 `resolveFamily`）决定，
 * 收录判定（拼错名核对）仍三层都算。
 *
 * 读取失败/缺表 → `lookup` 返回 undefined（通用层照常工作，只是没有标签；
 * 引擎侧「不静默」由调用方日志保证）。
 */

import { ERB_DECLARATION_EXTENSIONS, foldDigest, isErbDeclarationPath, stableHash } from '@kojo/plugin-api';
import type {
  FileIO,
  Logger,
  VariableDictionaryStatus,
  VariableInfo,
  VariableSchema,
  VariableSource,
} from '@kojo/plugin-api';

import { BITS_BY_FAMILY_INDEX } from './bit-tables';

/** 名称表键的来源层：`.csv` = 主表 / `.als` = 追加名表（`.ERH` 常量走另一条路，见 `lookup`） */
type NameTableSource = Extract<VariableSource, 'primary' | 'append'>;

interface VariableTable {
  byIndex: Map<string, string>;
  byName: Map<string, string>;
  /**
   * 键 → 来源层（**与 `byIndex`/`byName` 同一裁决：首个定义优先**，键新增时才记源）。
   * 存在的理由：族归属（`resolveFamily`）只许认主表 → 追加表这两层，而合并后的
   * 两张 Map 本身分不出"这个名字是哪一轮进来的"（ALS-R1）。
   */
  indexSource: Map<string, NameTableSource>;
  nameSource: Map<string, NameTableSource>;
}

/**
 * 把一个名称表文件**并入**累积表（纯函数；导出供测试）。
 *
 * 行格式（`.csv` 与 `.als` **实测同一套**，见 `variable-schema.test.ts` 的差异清单）：
 * `编号,名称[,注释]`；`;` 开头（含 tab 缩进的续行注释）与空行跳过；行首非数字不收录；
 * 名称取第二个字段原文，第三个字段不进名称。
 *
 * **裁决 = 首个定义优先**：已存在的 `编号` / `名称` 键一律不覆盖，只回计新增数。
 * 加载方按「先 `.csv` 后 `.als`」的顺序调用本函数 ⇒ 追加名表天然只补不盖。
 *
 * `source`（ALS-R1，additive）= 本轮往表里加的**是哪一层**，缺省 `'primary'`（主表）。
 * 只有"键第一次落地"那一轮的名称才记为该层 ⇒ 主表已有的编号/名称，`.als` 再写一遍
 * 也不改其来源（正是"只并集不覆盖"的另一面）。
 */
export function mergeVariableTable(
  target: VariableTable,
  text: string,
  source: NameTableSource = 'primary',
): { addedIndex: number; addedName: number } {
  const beforeIndex = target.byIndex.size;
  const beforeName = target.byName.size;
  for (const rawLine of text.split(/\r\n?|\n/)) {
    const line = rawLine.trim(); // `trim()` 顺带吃掉 UTF-8 BOM（U+FEFF 属 ES 空白集）
    if (line.length === 0 || line.startsWith(';')) continue;
    const firstComma = line.indexOf(',');
    if (firstComma <= 0) continue;
    const idx = line.slice(0, firstComma).trim();
    if (!/^\d+$/.test(idx)) continue;
    const rest = line.slice(firstComma + 1);
    const secondComma = rest.indexOf(',');
    const name = (secondComma >= 0 ? rest.slice(0, secondComma) : rest).trim();
    if (name.length === 0) continue;
    if (!target.byIndex.has(idx)) {
      target.byIndex.set(idx, name);
      target.indexSource.set(idx, source);
    }
    if (!target.byName.has(name)) {
      target.byName.set(name, idx);
      target.nameSource.set(name, source);
    }
  }
  return { addedIndex: target.byIndex.size - beforeIndex, addedName: target.byName.size - beforeName };
}

/** 解析单个变量名表 CSV（纯函数；导出供测试）——等价于并入一张空表 */
export function parseVariableCsv(text: string): VariableTable {
  const table: VariableTable = {
    byIndex: new Map(),
    byName: new Map(),
    indexSource: new Map(),
    nameSource: new Map(),
  };
  mergeVariableTable(table, text);
  return table;
}

/**
 * 家族级（数组行，如 `CFLAG` / `EXP`）中文标签 —— **策展常量，不是游戏提供的表**。
 *
 * 为什么内置：游戏目录**没有**机读的「变量家族 → 中文名」表 —— 已实证
 * `plugins/tw_csv_chs.xml`（JP→CN 词典）只覆盖**索引级**名称，不含家族键
 * （フラグ / 能力 / 素質 / 経験 …）；`CSV/{变量}.csv` 的表头 `;` 行是**分组标题**
 * 而非家族名（`Talent.csv` 首行 `;性別系列`、`EXP.csv` 首行 `;快感経験`，逐族不可依赖）。
 * 故家族名只能在适配器内置（游戏知识归 adapter，架构铁律 3）。
 *
 * 取值口径：优先采纳游戏内既有显示证据 —— CFLAG→フラグ / ABL→能力 / TALENT→素質
 * （`ERB/CHARALIST_DT/TEMP_CHARA_LIST_BY_DT.ERB` 的 `C_FILTERTARGET_NAME`）、
 * EXP→快感経験（`EXP.csv` 表头）；其余取 emuera 通用族名。改动本表 = 改产品的显示口径。
 */
export const FAMILY_LABELS: Record<string, string> = {
  BASE: '基础值',
  MAXBASE: '基础上限',
  ABL: '能力',
  TALENT: '素质',
  EXP: '快感经验',
  MARK: '刻印',
  CFLAG: '角色标志',
  FLAG: '全局标志',
  TFLAG: '临时标志',
  CSTR: '角色字符串',
  STR: '字符串',
  PALAM: '参数',
  SOURCE: '欲求',
  STAIN: '污渍',
  JUEL: '宝珠',
  ITEM: '道具',
  TEQUIP: '装备',
  EQUIP: '装备',
  TCVAR: '临时角色变量',
  TIME: '时间',
  DAY: '日期',
  TRAIN: '技能',
  // —— ZH-N 批（名表汉化扩面）：引擎全集里此前**无显示名**的族，逐条补齐 ——
  RELATION: '关系',
  GOTJUEL: '取得宝珠',
  DOWNBASE: '基础上降',
  CUP: '参数上升',
  CDOWN: '参数下降',
  ISASSI: '助手',
  NO: '角色编号',
  NAME: '真名',
  CALLNAME: '称呼',
  NICKNAME: '昵称',
  MASTERNAME: '主人名',
  CDFLAG: '角色详细标志',
  MONEY: '金钱',
  UP: '上升',
  DOWN: '下降',
  PALAMLV: '参数等级',
  EXPLV: '经验等级',
  EJAC: '射精次数',
  SAVESTR: '存档字符串',
  TSTR: '临时字符串',
  CONF: '设置',
  MFLAG: '怪物标志',
  CHARVAR: '角色自定变量',
};

/**
 * **引擎族全集**（策展常量）—— 家族头中文别名「全覆盖闸」的**分母**。
 *
 * 为什么另立一张表：`FAMILY_LABELS` 是**显示名**表，历史上被闸门当成分母 ⇒
 * 一个族只要没进策展表就**静默漏**（本批以前：`FAMILY_LABELS` 22 族之外的引擎具名族
 * 既不在显示名表、也不在别名表，闸门看不见）。本表把分母换成"引擎到底有哪些族"，
 * 于是**漏一个族必须报红**（`tests/family-alias.test.ts`）。
 *
 * 权威来源：`state-replay/src/var-model.ts` 的引擎级变量模型（依 `VariableCode.cs`
 * 与真实存档实测）。**不跨插件 import**（架构铁律 2：插件只依赖 `@kojo/plugin-api`）
 * ⇒ 族名以本表形态复制进 adapter（游戏/引擎知识归 adapter，架构铁律 3）。
 *
 * **全集边界（有意为之，不是遗漏）**：只收"作者会在条件 / 引用里写成表头"的**具名族**。
 * 以下三类**不在**本表，故闸门也不管它们——
 * - 通用字母数组 `A`–`Z` / `TA` / `TB` / `DA`–`DE` / `DITEMTYPE`：无固定语义，作者不会
 *   用中文表头去写它们；
 * - 执行上下文量 `TARGET` / `ASSI` / `MASTER` / `PLAYER` / `RESULT` / `COUNT` /
 *   `SELECTCOM` / `PREVCOM` / `NEXTCOM` / `ASSIPLAY` / `BOUGHT` / `PBAND` / `ITEMSALES` /
 *   `RANDDATA` / `NOITEM` / `LOSEBASE`：值是"当前场景的编号 / 返回值"，不是可枚举的名表；
 * - 语言层 `LOCAL` / `LOCALS` / `ARG` / `ARGS` / `LOCALSS` 与 `SAVEDATA_TEXT` / `MONEYLABEL`
 *   等 CALC 串：由糖的语言层与语句关键字轴消化（`PALAM` 即"轴撞词 ⇒ 进排除台账"的一例）。
 *
 * 引擎标识符大小写不敏感（`emuera.config:1 IGNORE CASE:YES`）⇒ 本表一律大写。
 */
export const ENGINE_FAMILIES: readonly string[] = Object.freeze([
  // —— 角色 1D 整数数组（引用 `X:i` → `X[TARGET,i]`）——
  'BASE',
  'MAXBASE',
  'ABL',
  'TALENT',
  'EXP',
  'MARK',
  'PALAM',
  'SOURCE',
  'EX',
  'CFLAG',
  'JUEL',
  'RELATION',
  'EQUIP',
  'TEQUIP',
  'STAIN',
  'GOTJUEL',
  'NOWEX',
  'DOWNBASE',
  'CUP',
  'CDOWN',
  'TCVAR',
  // —— 角色标量（整型 / 字符串）与角色 2D 整数数组 ——
  'ISASSI',
  'NO',
  'NAME',
  'CALLNAME',
  'NICKNAME',
  'MASTERNAME',
  'CSTR',
  'CDFLAG',
  // —— 全局 1D 整数数组（`X` 等价 `X:0`）——
  'DAY',
  'MONEY',
  'ITEM',
  'FLAG',
  'TFLAG',
  'UP',
  'DOWN',
  'PALAMLV',
  'EXPLV',
  'EJAC',
  'TIME',
  // —— 字符串族 ——
  'STR',
  'SAVESTR',
  'TSTR',
  // —— 游戏侧名表族（`CSV/CONF.csv` / `CSV/MFLAG.csv` / `CSV/CHARVAR.csv`）——
  'CONF',
  'MFLAG',
  'CHARVAR',
  // —— 引擎伪变量族（可写在条件位，作者同样按中文表头读）——
  'TRAIN',
  'RAND',
]);

/**
 * 家族头的**作者可写中文别名** —— 与 `FAMILY_LABELS`（家族**显示名**）**不同轴**的独立策展常量。
 *
 * - `FAMILY_LABELS`：家族 → 人类可读**显示名**（悬停描述 / 家族级 `lookup` 的 `description`），
 *   面向"看"（如 `FLAG:'全局标志'`）；
 * - `FAMILY_ALIASES`：表层中文**输入别名** → 引擎变量族头，面向"写"——作者在表达式 / 段条件里
 *   写 `现在:噴乳` 等价于原生 `NOWEX:噴乳`（语法糖 §表达式一节的族头中文化，D2 批起步；全量批收官）。
 *
 * **两者不许混用、不许覆盖**：显示名（`全局标志`）不是别名（`标记`），别名（`标记`）也不是
 * 显示名；把一张表当另一张用必然产出"作者写不出 / 读者看不懂"的错位。表小、策展、纯数据，
 * 与 `FAMILY_LABELS` 同属"游戏目录无机读表 ⇒ 适配器内置"（架构铁律 3）。未登记 ⇒ 不猜。
 *
 * 注：`随机` 同时是**随机块的块关键字**（糖的语言层），本表只声明"它在**表达式位**的族头
 * 别名 = `RAND`"；块头位由词法器先判（`lexer.classifyLine`），两义不冲突（消歧见 D2 批测试）。
 *
 * **表必须是"无原型"对象**（`Object.create(null)`）：查表键来自**作者字节**，普通对象字面量
 * 会让 `constructor:` / `hasOwnProperty:` 这类未登记输入命中 `Object.prototype` 成员（函数），
 * 静默替换成函数源码 —— 正是"未登记 ⇒ 不猜"要根除的 fail-open。
 */
const aliasTable = (entries: Record<string, string>): Readonly<Record<string, string>> =>
  Object.assign(Object.create(null) as Record<string, string>, entries);

/**
 * 全量批策展口径（目标 = 安全上限；每条别名都可考据，宁缺毋滥）：
 * 1. 别名取「作者会自然写的表头形」——能站住的显示名原样采纳（本批新增 19 条 = `FAMILY_LABELS`
 *    里除 `FLAG` / `TFLAG`（沿用 D2 绰号）与 `PALAM`（排除台账）之外的全部显示名 + 装备对拆分名）；
 * 2. 一形不可配两族：`TEQUIP` / `EQUIP` 显示名同为「装备」⇒「装备」归 `EQUIP`、`TEQUIP` 取
 *    「临时装备」（对齐 emuera 一時装備；T 系临时族显示名皆「临时」前缀：TFLAG / TCVAR 同款）；
 * 3. 长别名包含短别名（「角色字符串」⊃「字符串」、「临时装备」⊃「装备」）可同登：写侧按
 *    **标识符整段**匹配（`lowerFamilyAliases` 先扫标识符 run 再查表）⇒「角色字符串:」整段命中
 *    `CSTR:`，绝不切出「字符串:」误配 `STR:`（消歧钉在 kojo-sugar 的「字节对照」表驱动测试上）；
 * 4. 撞语言关键字的族不进表、进 `FAMILY_ALIAS_EXCLUSIONS` 台账（全覆盖闸要求二选一）。
 *
 * 另：`FLAG` / `TFLAG` 保持 D2 绰号（「标记」/「时标」）——**不做显示名整表合并**：两张表
 * 各自策展（「全局标志」/「临时标志」不是别名），本批只是新增条目恰好与显示名同形。
 *
 * **ZH-N 批（名表汉化扩面）**：分母从 `FAMILY_LABELS` 换成 `ENGINE_FAMILIES`（引擎族全集），
 * 于是"没进表的族"从静默漏变成报红。新增 23 条沿用同一套四条口径：显示名原样采纳、
 * 一形不配两族、长别名与短别名可同登（写侧按标识符整段匹配）、撞关键字 / 语义无据的族
 * **不进表而进 `FAMILY_ALIAS_EXCLUSIONS` 台账**。
 */
export const FAMILY_ALIASES: Readonly<Record<string, string>> = aliasTable({
  // —— D2 批原样（既有 4 条，一字不动）——
  现在: 'NOWEX',
  时标: 'TFLAG',
  标记: 'FLAG',
  随机: 'RAND',
  // —— 全量批新增 19 条（顺序 = `FAMILY_LABELS` 声明序；`PALAM` 见排除台账）——
  基础值: 'BASE',
  基础上限: 'MAXBASE',
  能力: 'ABL',
  素质: 'TALENT',
  快感经验: 'EXP',
  刻印: 'MARK',
  角色标志: 'CFLAG',
  角色字符串: 'CSTR',
  字符串: 'STR',
  欲求: 'SOURCE',
  污渍: 'STAIN',
  宝珠: 'JUEL',
  道具: 'ITEM',
  临时装备: 'TEQUIP',
  装备: 'EQUIP',
  临时角色变量: 'TCVAR',
  时间: 'TIME',
  日期: 'DAY',
  技能: 'TRAIN',
  // —— ZH-N 批新增 23 条（顺序 = `ENGINE_FAMILIES` 声明序；`PALAM` / `EX` 见排除台账）——
  关系: 'RELATION',
  取得宝珠: 'GOTJUEL',
  基础上降: 'DOWNBASE',
  参数上升: 'CUP',
  参数下降: 'CDOWN',
  助手: 'ISASSI',
  角色编号: 'NO',
  真名: 'NAME',
  称呼: 'CALLNAME',
  昵称: 'NICKNAME',
  主人名: 'MASTERNAME',
  角色详细标志: 'CDFLAG',
  金钱: 'MONEY',
  上升: 'UP',
  下降: 'DOWN',
  参数等级: 'PALAMLV',
  经验等级: 'EXPLV',
  射精次数: 'EJAC',
  存档字符串: 'SAVESTR',
  临时字符串: 'TSTR',
  设置: 'CONF',
  怪物标志: 'MFLAG',
  角色自定变量: 'CHARVAR',
});

/** `FAMILY_ALIASES` 的反向表（族头 → 中文别名；键统一大写 ⇒ 引擎大小写不敏感） */
export const FAMILY_ALIASES_REVERSE: Readonly<Record<string, string>> = aliasTable(
  Object.fromEntries(
    Object.entries(FAMILY_ALIASES).map(([alias, family]) => [family.toUpperCase(), alias]),
  ),
);

/**
 * `FAMILY_ALIASES` 的**排除名单**（家族 → 一行理由）：暂不登记的族在此留名，不留白——
 * 全覆盖闸（`tests/family-alias.test.ts`）要求 `ENGINE_FAMILIES`（引擎族全集）**每族
 * 要么有别名、要么在此名单
 * 且有理由**，防"悄悄没登记"（增删条目时三张台账对账）。
 *
 * 两类理由各有其位：**①撞语言关键字**（作者写了会两义）；**②中文表头形无实证**
 * （宁缺毋滥——猜一个显示名 = 造一个作者不会写、读者也不认的假词）。
 *
 * 同由 `aliasTable` 造（无原型）：本台账键 = 引擎族头（ASCII 大写），不装作者输入。
 */
export const FAMILY_ALIAS_EXCLUSIONS: Readonly<Record<string, string>> = aliasTable({
  PALAM: '「参数」是语法层关键字（时机命名参数声明 `参数: ARG`，规范 §3.2）：同词再作族头别名 = 一形两义，宁缺',
  EX: '中文表头形无实证（本仓语料 / 名表未覆盖该族语义）⇒ 不猜别名；待名表在位后按 CSV 表头补登',
});

/**
 * **派生族 → 名表来源族**（KW-15B）：引擎把**同一张名称表**挂在两个族头下——派生族自己
 * 没有 `CSV/{族}.csv`，它的具名索引住在姊妹族的表里（编号同源）。
 *
 * 为什么需要这张表：`lookup(族, 名字)` 原先只查 `tables.get(族)` ⇒ 派生族**一张表都没有**，
 * 于是 `MAXBASE:酒气` 这类**引擎认得**的写法一律落 `named-index` 未知（kw15 真语料实测
 * 328 条具名索引未知里占 286）。补上它是**换算**（名字 → 姊妹表里的编号），不是猜编号：
 * 姊妹表里查不到这个名字 ⇒ 照原样落未知，不兜底 0、不 fuzzy。
 *
 * **判性取证**（第 0 步，两盘独立复验；口径＝行号:出处）：
 * - `MAXBASE` → `BASE`：`Base.csv:15 = 酒気` / `Base.als:15 = 酒气`，盘上**无** `MAXBASE.csv|.als`；
 *   真语料 `ERB/` 里 `MAXBASE:酒気` 658 处，且与 `BASE:` **同一行同名的配对 1819 行**
 *   （其中 18 行在游戏自带核心文件 `ERB/COMMON.ERB` / `ERB/BATTLE.ERB`，如
 *   `BATTLE.ERB:14 LOCAL = 100 * BASE:MASTER:体力 / MAXBASE:MASTER:体力` ⇒ 官方同式共用编号）；
 *   `CSV/VariableSize.csv:93-94` 两族尺寸同为 100。
 * - `DOWNBASE` → `BASE`：盘上无 `DOWNBASE.*`；`DOWNBASE:気力` 647 / `:体力` 495 / `:精力` 12
 *   全落在 `Base` 表；`VariableSize.csv` 未改其尺寸（引擎默认与 `BASE` 同轴）。
 * - `NOWEX` → `EX`：盘上无 `NOWEX.*`；46 个具名索引里 **27 个命中 `ex.csv`、0 个命中 `exp.csv`**
 *   （`TotalEX` 只在 `ex.csv`，`exp.csv` 0 命中），`VariableSize.csv:97/:101` 给出
 *   `EXP,200` 与 `EX,100` / `NOWEX,100` —— 尺寸同 `EX` 异 `EXP` ⇒ 同源的是 `EX` 不是 `EXP`。
 *
 * **裁决次序（不许被本表破坏）**：本族自有名表**永远优先**（`tables.has(族)` 即不借），
 * 所以模组若真带一份 `MAXBASE.csv`，本表一条都不生效；借用只发生在"本族一张表都没有"时。
 * 借来的表就是姊妹族那张**已按 先 `.csv` → 后 `.als` → 再市场字典包 三轮合并完**的成品
 * ⇒ 追加名表"只并集不覆盖"的轮序在本腿上原样成立（本表不参与合并，只在读端改道）。
 *
 * **消费面**：只喂 `lookup()` 的索引腿（编号换算）。`names()` 的枚举面**不改道**——那是
 * 补全 / 反糖的"这族能写哪些名字"，改道会把姊妹族的槽位当本族候选推给作者；
 * `slotCn()` 同理不动。全覆盖闸见 `tests/name-table-source.test.ts`。
 *
 * **与核对轴双账**（KW-22 判性）：核对侧白名单在 kojo-vocab 的 `CHECKED_FAMILY_NAME_TABLES`，
 * 准入判据不同（warn 面实证，故不收 `MAXBASE`）；两表重叠边同向由 app 侧
 * `name-table-borrow-agreement.test.ts` 钉死。
 *
 * 同由 `aliasTable` 造（无原型）：查表键来自作者字节。
 */
export const DERIVED_NAME_TABLE_SOURCES: Readonly<Record<string, string>> = aliasTable({
  MAXBASE: 'BASE',
  DOWNBASE: 'BASE',
  NOWEX: 'EX',
});

/**
 * `DERIVED_NAME_TABLE_SOURCES` 的**排除台账**（族 → 一句理由）：`ENGINE_FAMILIES` 全集里
 * 不借姊妹族名表的族**逐族留名**，防"悄悄漏一个派生族"——全覆盖闸要求
 * **每族恰落一处**（在册借表 / 本台账），两条台账之和 = 全集（`tests/name-table-source.test.ts`）。
 *
 * 理由只有三类：**①自有名表**（eraTW 原厂就带 `CSV/{族}.csv`，无需借）；
 * **②无具名索引轴**（唯一索引位是角色号 / 串号，作者不会写中文槽名）；
 * **③本批未取到借表实证**（宁缺毋滥——没有"名字落在别族表里且跑得通"的语料配对就不登记，
 * 语料计数按 `usage` 标出，后续批次拿到证据再升级为在册）。
 */
export const DERIVED_NAME_TABLE_EXCLUSIONS: Readonly<Record<string, string>> = aliasTable({
  BASE: '①自有名表 CSV/Base.csv（＋ Base.als 追加层）',
  ABL: '①自有名表 CSV/Abl.csv',
  TALENT: '①自有名表 CSV/Talent.csv',
  EXP: '①自有名表 CSV/exp.csv（与 EX 是两张**不同**的表：EXP,200 vs EX,100）',
  MARK: '①自有名表 CSV/Mark.csv',
  PALAM: '①自有名表 CSV/Palam.csv',
  SOURCE: '①自有名表 CSV/source.csv',
  EX: '①自有名表 CSV/ex.csv（本族是 NOWEX 的**来源**，自己不借）',
  CFLAG: '①自有名表 CSV/CFLAG.csv',
  JUEL: '①自有名表 CSV/Juel.csv',
  EQUIP: '①自有名表 CSV/Equip.csv',
  TEQUIP: '①自有名表 CSV/Tequip.csv',
  STAIN: '①自有名表 CSV/Stain.csv',
  TCVAR: '①自有名表 CSV/TCVAR.csv',
  CSTR: '①自有名表 CSV/CSTR.csv',
  DAY: '①自有名表 CSV/DAY.csv',
  ITEM: '①自有名表 CSV/Item.csv',
  FLAG: '①自有名表 CSV/FLAG.csv',
  TFLAG: '①自有名表 CSV/TFLAG.csv',
  TIME: '①自有名表 CSV/TIME.csv',
  STR: '①自有名表 CSV/Str.csv',
  TRAIN: '①自有名表 CSV/Train.csv',
  RELATION: '②唯一索引位是角色号（好感对象），非枚举槽名 ⇒ 无名表轴可借',
  ISASSI: '②标量族（索引位＝角色号），语料具名索引 0 例',
  NO: '②标量族（索引位＝角色号）；具名位实为角色变量（語料 967 例经核非槽名）',
  NAME: '②字符串标量族（索引位＝角色号）；具名位＝角色变量（173 例）',
  CALLNAME: '②字符串标量族（索引位＝角色号）；具名位＝角色变量（19 万例，MASTER/CHARA 系）',
  NICKNAME: '②字符串标量族（索引位＝角色号）；具名位＝角色变量（36 例）',
  MASTERNAME: '②字符串标量族（索引位＝角色号）；具名位＝角色变量（17,437 例）',
  CDFLAG: '②二维角色标志：索引位＝角色号 + 位号，语料具名索引 0 例',
  MONEY: '②全局零钱槽（索引＝钱种编号）；具名位是变量名（36 例）⇒ 无借表实证',
  UP: '③引擎"上回合差值"派生态，槽轴与 BASE 同源但语料未取到与 BASE 同行配对的具名实证（41 例具名位经核为变量名）⇒ 本批不登记',
  DOWN: '③同 `UP`：语料具名索引 0 例 ⇒ 无实证，不登记',
  PALAMLV: '③等级门槛族（索引轴疑同 PALAM）；具名位 18 例经核为变量名 ⇒ 本批不登记',
  EXPLV: '③等级门槛族（索引轴疑同 EXP/EX）；具名索引 0 例 ⇒ 无实证，不登记',
  EJAC: '③全局射精计数槽（索引疑同 BASE 的 射精 轴）；具名索引 0 例 ⇒ 无实证，不登记',
  CUP: '③参数上升槽（具名 805 例经核为角色变量 ⇒ 槽名实证 0）⇒ 本批不登记',
  CDOWN: '③参数下降槽（同 CUP 口径，具名 4 例经核为变量名）⇒ 本批不登记',
  GOTJUEL: '③取得宝珠数（索引轴疑同 JUEL）；具名 5 例经核为变量名 ⇒ 本批不登记',
  SAVESTR: '②存档字符串族：索引位＝串号（0..N），无名表轴',
  TSTR: '②临时字符串族：索引位＝串号，无名表轴',
  CONF: '①名表按约定属本族（CSV/CONF.csv 由设置模组自带）；本盘缺表 = **数据缺席**，不是"借别族"⇒ 缺表由 loader 日志可见',
  MFLAG: '①名表按约定属本族（CSV/MFLAG.csv 同上）；本盘缺表 ⇒ 数据缺席，不借表',
  CHARVAR: '①名表按约定属本族（CSV/CHARVAR.csv 同上）；本盘缺表 ⇒ 数据缺席，不借表',
  RAND: '②引擎伪变量族（`RAND:x:y` 是取随机数算式，索引位＝表达式）⇒ 无名字可查',
});

/**
 * 解析游戏自带 JP→CN 名词典（`plugins/tw_csv_chs.xml`）→ `Map<日文名, 中文名>`（纯函数）。
 *
 * 文件形态：`<map>` 下大量 `<p><k>日文</k><v>中文</v></p>`（引擎 `MAP_FROMXML` 消费）。
 * - 只认完整的 `<p>` 段；`<k>` 为空跳过；**同名取首条**（与引擎 MAP 装载顺序一致）；
 * - 容忍 UTF-8 BOM；解析不到任何条目 → 空 Map（调用方回落原文，绝不猜）。
 */
export function parseChsMap(xml: string): Map<string, string> {
  const map = new Map<string, string>();
  const src = xml.charCodeAt(0) === 0xfeff ? xml.slice(1) : xml;
  const re = /<p>\s*<k>([\s\S]*?)<\/k>\s*<v>([\s\S]*?)<\/v>\s*<\/p>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const k = m[1] ?? '';
    const v = m[2] ?? '';
    if (k.length === 0) continue;
    if (!map.has(k)) map.set(k, v);
  }
  return map;
}

/**
 * 槽位名的**词形归一**（JP→CN 词典两侧同一函数 ⇒ "存进去什么形状、查回来就按什么形状"）：
 * 去 UTF-8 BOM + 去首尾空白。**不做大小写折叠、不做全半角折叠**——本词典的键是**显示词**
 * （日文/中文，无大小写概念），任何折叠都是在"猜等价"。
 */
const normalizeSlotKey = (text: string): string =>
  (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).trim();

/**
 * **JP→CN 槽名词典**（不可变包装）——把 `parseChsMap` 的解析产物升级成一个**可查的公开通道**。
 *
 * 以前这张 Map 只喂 `lookup()` 的 `description`（悬停），所以"中文槽名 → 引擎原名"这条路
 * **在字典外根本不存在** ⇒ 消费方（升糖 / 预览）拿不到。本包装只做三件事：
 * ①冻结一份**私有 Map**（外部拿不到引用，改不动）；②查询前 `normalizeSlotKey`；
 * ③查不到 ⇒ `undefined`（**绝不返回原文冒充命中**，与 `familyAlias` 同一条红线）。
 *
 * 导出为接口 + 工厂（不依赖 `FileIO` 即可单测，也可被装配代码直接复用）。
 */
export interface ChsSlotDictionary {
  /** 词典在位条目数（0 = 无词典 ⇒ 所有查询恒 `undefined`） */
  readonly size: number;
  /** 日文原名 → 中文名；查不到 ⇒ `undefined`（不猜、不回原文） */
  cnForJp(jpName: string): string | undefined;
}

/** 由词条（`parseChsMap` 的产物或任意键值对）造只读词典；**同名取首条**（与词典装载一致） */
export function createChsSlotDictionary(
  entries: Iterable<readonly [string, string]>,
): ChsSlotDictionary {
  const table = new Map<string, string>();
  for (const [jp, cn] of entries) {
    const k = normalizeSlotKey(jp);
    const v = normalizeSlotKey(cn);
    if (k.length === 0 || v.length === 0) continue;
    if (!table.has(k)) table.set(k, v);
  }
  return {
    get size(): number {
      return table.size;
    },
    cnForJp(jpName: string): string | undefined {
      return table.get(normalizeSlotKey(jpName));
    },
  };
}

export interface LoadVariableSchemaOptions {
  io: FileIO;
  /** 游戏 CSV 根目录（绝对路径） */
  csvDir: string;
  /** 变量名汉化词典路径（绝对路径；缺省 = 无词典，名称一律原文） */
  chsMapPath?: string;
  /**
   * ERB 根目录（绝对路径；FT-1）。**缺省 = 完全不读 `.ERH`** ⇒ 不传本参数的调用方
   * （含既有 `*.als` 语料自证）字典与摘要逐字不变。
   */
  erbDir?: string;
  /**
   * 市场字典包（`kind === 'dict-pack'`）的 contentDir 列表（KM-15；additive）。
   *
   * 轮序：游戏主表（`csvDir/*.csv`）→ 游戏追加名表（`csvDir/*.als`）→ 本列表
   * （目录间与文件间**按路径排序**：先定义优先的裁决不许随枚举顺序漂）。
   * 每个目录里的名表文件（仍只收 `.csv` / `.als` 两种，变量名 = 去扩展名大写）
   * **一律以 `source: 'append'` 并入**——市场包没有"主表"语义：改一个主表编号的
   * 名称 = 改所有人已有产物的字面（`byIndex` 是悬停描述与降糖产物的唯一来源）。
   * 缺省 / 空数组 = 不读市场，与历史行为逐字一致（零新增输出）。
   */
  marketAppendDirs?: readonly string[];
  log: Logger;
}

/** 名称表文件：`{变量名}.csv` = 主表 / `{变量名}.als` = 追加名表（市场字典包同轮收两种） */
interface NameTableFile {
  variableName: string;
  path: string;
}

/** 字符串路径序（确定性：目录与文件两级的"先定义优先"裁决都不许随枚举顺序漂） */
const comparePaths = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** `.ERH` 声明行的前置关键字（Emuera `UserDefinedVariableData.Create` 认的关键词集） */
const ERH_DECL_KEYWORDS = new Set([
  'CONST',
  'LOCAL',
  'STATIC',
  'DYNAMIC',
  'GLOBAL',
  'SAVEDATA',
  'REF',
  'OUT',
  'CHARADATA',
]);

/** 整数字面量（十进制 / `0x` 十六进制）→ 编号；其它形态（表达式、数组、字符串）一律不认 */
function integerLiteral(text: string): number | undefined {
  const s = text.trim();
  if (!/^(0[xX][0-9a-fA-F]+|[0-9]+)$/.test(s)) return undefined;
  const n = /^0[xX]/.test(s) ? Number.parseInt(s.slice(2), 16) : Number.parseInt(s, 10);
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

/**
 * 解析 `.ERH` 声明行 → **作者自定名表** `Map<大写名称, 整数编号>`（纯函数；导出供测试）。
 *
 * 收的是**"名字 = 一个整数"**这一类声明——引擎侧它们与 CSV 名称表无关，是**全局具名常量**，
 * `族头:名字` 走的是"索引位是一个表达式"这条普通求值路（`VariableEvaluator.cs:215` 只对
 * **字面串**索引走 CSV 名称表；标识符索引直接求值）。实测盘上形态（画蛇添足版整棵 ERB 子树
 * 153 份 `.ERH` / 7,223 条声明行，本表收 5,755 个名字；魔王版 169 份 / 6,407 名，原生官方
 * 4.842 是 37 份 / 1,094 名）：
 * - `#DIM CONST NAME = 1101`（本表主体；含 `0x` 十六进制 88 条）
 * - `#DEFINE NAME 0`（纯整数 2 条；其余 `#DEFINE` 是 `"字符串"` / `TIME:2` / 名字别名 → 不收）
 * - `#DIM NAME, 10`（声明的是"新变量族"，不是"名字=编号"）
 * - `#DIM NAME = 351`（66 条，**无 `CONST` ⇒ 可写变量**，运行期可被改写 ⇒ 收了就是猜）
 * - `#DIM CONST NAME = 0, 100, 500`（数组，无唯一编号）
 *   / `#DIM CONST NAME = 0x44 + COLOR_FROMNAME(…)`（表达式，不在字典里求值）——**一个都不收**。
 * 行尾 `;` 注释实测常见（`#DIM CONST LIST_MAX_SORT = 1 ;コメント`），先截后解析。
 *
 * 键按**大写**存（`emuera.config:1 IGNORE CASE:YES` ⇒ 引擎标识符本就大小写不敏感），
 * 同名**首个定义优先**（与名称表同一裁决口径；实测三张盘 **0 组"同名不同值"**，故顺序不影响结果）。
 */
export function parseErhConsts(text: string): Map<string, number> {
  const out = new Map<string, number>();
  const put = (name: string, value: number): void => {
    const key = name.toUpperCase();
    if (key.length === 0 || out.has(key)) return;
    out.set(key, value);
  };
  for (const rawLine of text.split(/\r\n?|\n/)) {
    // `trim()` 顺带吃掉 UTF-8 BOM；`;` 起行 = 整行注释，行中 `;` = 行尾注释 ⇒ 一律先截断
    const head = rawLine.trim();
    if (!head.startsWith('#')) continue;
    const semi = head.indexOf(';');
    const line = (semi >= 0 ? head.slice(0, semi) : head).trim();
    const m = /^#(DIMS|DIMF|DIM|DEFINE)([\s\S]*)$/i.exec(line);
    if (!m) continue;
    let rest = (m[2] ?? '').trim();
    const keywords = new Set<string>();
    if (m[1]!.toUpperCase() !== 'DEFINE') {
      for (;;) {
        const km = /^([A-Za-z_][A-Za-z0-9_]*)[\s\S]*$/.exec(rest);
        if (km === null) break;
        const kw = (km[1] ?? '').toUpperCase();
        if (!ERH_DECL_KEYWORDS.has(kw)) break;
        keywords.add(kw);
        rest = (km[0] ?? '').slice(km[1]!.length).trim();
      }
      if (!keywords.has('CONST')) continue; // 普通 `#DIM NAME, 10` 是"新变量族"，不是"名字=编号"
      const eq = rest.indexOf('=');
      if (eq <= 0) continue;
      const name = (rest.slice(0, eq) ?? '').trim();
      const value = integerLiteral(rest.slice(eq + 1) ?? '');
      if (value === undefined) continue;
      put(name, value);
      continue;
    }
    const space = rest.search(/[\s(]/);
    const name = (space < 0 ? rest : rest.slice(0, space)).trim();
    const value = integerLiteral(space < 0 ? '' : rest.slice(space));
    if (value === undefined) continue;
    put(name, value);
  }
  return out;
}

/**
 * 位表挂接（KC-1b）：把策展位表（`bit-tables.ts`）按 `(族:号)` 挂到 `lookup()` 的返回值上。
 *
 * - 只在**能确定编号**时挂（`resolvedIndex` 有值）；家族级查询（无索引）不挂。
 * - 策展表里没有该 `(族:号)` ⇒ **不加字段**（不猜、不伪造空位表）。
 * - 位表是冻结只读常量，同族同号多次查询共享同一份数组（零拷贝、零状态）。
 */
function withBits(info: VariableInfo): VariableInfo {
  if (info.resolvedIndex === undefined) return info;
  const bits = BITS_BY_FAMILY_INDEX.get(`${info.name}:${info.resolvedIndex}`);
  if (bits !== undefined) info.bits = bits;
  return info;
}

/**
 * 词典读失败归类的**唯一一处**（TW-DICT-VISIBLE）：`'missing'` = 文件不在位，
 * `'read-error'` = 在位但读不动。
 *
 * 判据 = 平台桥在异常串里带出的"文件不存在"痕迹。Rust 侧原样转发 `std::io::Error` 的
 * Display（`read {path}: {e}`），各平台文案不同（Windows `系统找不到指定的文件。 (os error 2)`、
 * Unix `No such file or directory (os error 2)`），故只认跨平台稳定的片段。
 * **认不出一律 `'read-error'`**：宁可说"读失败"，也不猜"没装"（猜错会让作者去装一份
 * 其实已经存在的词典）。不为此新开一次 `stat` —— 事实只取这条既有读盘路径。
 */
function classifyDictionaryReadFailure(err: unknown): 'missing' | 'read-error' {
  const text = String(err).toLowerCase();
  return /(os error 2\b|enoent|no such file|找不到)/.test(text) ? 'missing' : 'read-error';
}

/**
 * 加载 eraTW 变量字典：扫描 `CSV/` 根目录的全部 `*.csv` 名称表**与** `*.als` 追加名表
 * （文件名去掉扩展名后大写即变量名；子目录不进入——Chara 子目录是角色数据，不是变量表），
 * 再把市场字典包目录（`marketAppendDirs`，KM-15）里的名表**同轮并入**。
 *
 * 三轮顺序 = 裁决顺序：先把全部 `.csv` 建成主表，再把游戏 `.als` 并入，
 * 最后并市场字典包名表（目录间与文件间按路径排序）——同一条"首个定义优先"
 * ⇒ 主表的编号名称逐字不变，追加层只贡献新名称 / 主表缺的编号。
 */
export async function loadEratwVariableSchema(opts: LoadVariableSchemaOptions): Promise<VariableSchema> {
  const { io, csvDir, chsMapPath, erbDir, log } = opts;
  const tables = new Map<string, VariableTable>();
  /** 输入摘要素材：实际读到的每个名称表文件的「路径 + 正文」哈希（排序后折叠 ⇒ 与目录顺序无关） */
  const digestParts: string[] = [];

  let entries: Awaited<ReturnType<FileIO['listDir']>>;
  try {
    entries = await io.listDir(csvDir);
  } catch (err) {
    log.warn(`变量字典加载失败（CSV 目录不可读）：${csvDir} — ${String(err)}`);
    entries = [];
  }

  /** 主表与追加名表**分桶收集** ⇒ 加载顺序恒为"先全部主表，再全部追加表"（与目录枚举顺序无关） */
  const primaryFiles: NameTableFile[] = [];
  const appendFiles: NameTableFile[] = [];
  for (const e of entries) {
    if (e.isDirectory) continue;
    if (/\.csv$/i.test(e.name)) {
      const variableName = e.name.replace(/\.csv$/i, '').toUpperCase();
      if (variableName.length > 0) primaryFiles.push({ variableName, path: e.path });
    } else if (/\.als$/i.test(e.name)) {
      const variableName = e.name.replace(/\.als$/i, '').toUpperCase();
      if (variableName.length > 0) appendFiles.push({ variableName, path: e.path });
    }
  }

  let appendedNames = 0;
  let appendedIndexes = 0;
  const tableOf = (variableName: string): VariableTable => {
    let t = tables.get(variableName);
    if (!t) {
      t = { byIndex: new Map(), byName: new Map(), indexSource: new Map(), nameSource: new Map() };
      tables.set(variableName, t);
    }
    return t;
  };

  /**
   * 一轮加载：**一次批量读** → 按序并入表 → 记摘要。
   *
   * 2026-10-16 桥分叉批把这里的逐文件 `await io.readText()` 换掉：串行 await-in-loop 下
   * 每份文件 = 两趟 IPC 往返，52 份名称表就烧掉 715ms（真语料实测）。
   * `readTexts` 一次 `read_files_raw` 批带回 N 份，失败位是 `null`（契约：不整批抛），
   * 与旧的"单文件读失败只 warn 跳过"同一可见口径——**不静默**。
   * 并入顺序 = 入参顺序 ⇒「首个定义优先」的裁决与摘要顺序逐字不变。
   */
  const runPass = async (files: readonly NameTableFile[], source: NameTableSource): Promise<void> => {
    if (files.length === 0) return;
    const texts = await io.readTexts(files.map((f) => f.path));
    for (let i = 0; i < files.length; i++) {
      const f = files[i]!;
      const tf = texts[i];
      if (tf === null || tf === undefined) {
        log.warn(`变量表读取失败（跳过）：${f.path}`);
        continue;
      }
      const merged = mergeVariableTable(tableOf(f.variableName), tf.text, source);
      digestParts.push(stableHash(`${f.path}\u0000${tf.text}`));
      if (source === 'append') {
        appendedNames += merged.addedName;
        appendedIndexes += merged.addedIndex;
      }
    }
  };

  await runPass(primaryFiles, 'primary');
  await runPass(appendFiles, 'append');
  if (appendFiles.length > 0) {
    log.info(
      `追加名表（*.als）：${appendFiles.length} 份，并入 ${appendedNames} 个新名称 / ${appendedIndexes} 个新编号（主表已有的编号名称不改写）`,
    );
  }

  /**
   * 第三轮：市场字典包（KM-15）。目录与文件**都先按路径排序**再并入（`runPass` 逐文件
   * 读并入 `digestParts` ⇒ 字典换了指纹就变），故"先定义优先"的裁决与市场安装顺序 /
   * 目录枚举顺序无关。全部按 `'append'` 记源：主表仍只认游戏 CSV 目录。
   * 目录不可读 / 文件读失败一律 warn 跳过（不静默），其余输入照常。
   */
  const marketAppendNamesStart = appendedNames;
  const marketAppendIndexesStart = appendedIndexes;
  const marketDirs = [...(opts.marketAppendDirs ?? [])].sort(comparePaths);
  const marketFiles: NameTableFile[] = [];
  for (const dir of marketDirs) {
    let dirEntries: Awaited<ReturnType<FileIO['listDir']>>;
    try {
      dirEntries = await io.listDir(dir);
    } catch (err) {
      log.warn(`变量字典：市场字典包目录不可读（跳过）：${dir} — ${String(err)}`);
      continue;
    }
    for (const e of dirEntries) {
      if (e.isDirectory) continue;
      const m = /\.(csv|als)$/i.exec(e.name);
      if (m === null) continue;
      const variableName = e.name.slice(0, e.name.length - m[0].length).toUpperCase();
      if (variableName.length > 0) marketFiles.push({ variableName, path: e.path });
    }
  }
  marketFiles.sort((a, b) => comparePaths(a.path, b.path));
  await runPass(marketFiles, 'append');
  if (marketFiles.length > 0) {
    log.info(
      `市场字典包追加名表：${marketDirs.length} 个目录 / ${marketFiles.length} 份，并入 ` +
        `${appendedNames - marketAppendNamesStart} 个新名称 / ${appendedIndexes - marketAppendIndexesStart} 个新编号（主表已有的编号名称不改写）`,
    );
  }

  /**
   * 作者自定名表（整棵 ERB 子树内的 `*.ERH` 具名常量声明，FT-1）——**全局一张，不按角色分桶**。
   *
   * 取证结论（Emuera 源码克隆，分支 develop-skiasharp）：
   * `.ERH` 由 `Process.cs:221` 一次性从**整个 ERB 根**装载（递归与否取
   * `Config.SearchSubdirectory`，eraTW `emuera.config:39 SEARCH SUBFOLDERS:YES` ⇒ 全树），
   * 每行的 `#DIM` 进**同一条**队列（`ErhLoader.cs:126`，isPrivate 恒为 false），
   * 全部文件读完才统一处理（`ErhLoader.cs:284-370`），最终落进
   * `IdentifierDictionary.cs:436-444` 的 `varTokenDic`/`nameDic`——**键只有名字，
   * 没有文件/角色维度**。⇒ 引擎侧"声明即全局可见"，跨角色引用是合法的既有写法
   * （画蛇添足版收 5,755 个名字、**0 组同名不同值**；引擎用 `Dictionary.Add`，重名直接报错），
   * 故本表按全局收录不会引入引擎不认的误判；`#DIM LOCAL`（函数体内）不属 `.ERH` 装载路，
   * 本表天然不涉及。
   */
  const erhConsts = new Map<string, number>();
  if (erbDir !== undefined) {
    /** 实际要读的 `.ERH` 路径（排序后 = 摘要与"首个定义优先"的裁决序） */
    let erhPaths: string[] = [];
    try {
      // `filter` 由内核兑现且**只筛输出条目、不剪枝**（见 `WalkOptions`；2026-10-16 桥分叉批）⇒
      // 目录侧无需放行以外的技巧，但**本层不信任回来的都是 `.ERH`**：读盘前自己再按扩展名筛一遍
      // （读集合的规模是本函数的性能与安全边界，不能委托给一具可能跨进程的桥）。
      // 判扩展名一律问契约层单一真源（FT-2 收口），本包不再抄第二份 `.erh` 字面量。
      const found = await io.walkDir(erbDir, {
        // `extensions` 与 `filter` **同时给**：前者把 10,052 条载荷压到 179 条（桥侧筛），
        // 后者在内核兜语义。两者的口径同一条（只筛输出、不剪枝），取交集不变。
        extensions: ERB_DECLARATION_EXTENSIONS,
        filter: (e) => e.isDirectory || isErbDeclarationPath(e.name),
        /**
         * **背景档**（WALK-LANE，2026-12-11）：这一趟只为补全/校验凑 `.erh` 常量表，
         * 没有任何界面在等它；而它和索引走的是同一棵 `…\ERB`。开项目那一刻两者同时到，
         * 走查闸只有一扇——真壳实测索引那趟因此多背了 ~470ms（walk 860 里的一大截）。
         * 让给索引：索引先走（`priority: 0`），这一趟在闸外排队，晚 0.3s 没人看得出。
         */
        priority: 2,
      });
      // 确定性顺序：首个定义优先的裁决不该随目录枚举顺序漂移（引擎按路径排序装载）
      erhPaths = found
        .filter((e) => !e.isDirectory && isErbDeclarationPath(e.name))
        .map((e) => e.path)
        .sort(comparePaths);
    } catch (err) {
      log.warn(`自定名表扫描失败（跳过，具名索引回落名称表）：${erbDir} — ${String(err)}`);
    }
    // 一次批量读替掉逐份 `await readText`：真语料上这里是 24.4 秒（4,519 份串行 IPC 往返）
    const erhTexts = erhPaths.length > 0 ? await io.readTexts(erhPaths) : [];
    let skippedDup = 0;
    for (let i = 0; i < erhPaths.length; i++) {
      const path = erhPaths[i]!;
      const tf = erhTexts[i];
      if (tf === null || tf === undefined) {
        log.warn(`自定名表读取失败（跳过）：${path}`);
        continue;
      }
      digestParts.push(stableHash(`${path}\u0000${tf.text}`));
      for (const [name, value] of parseErhConsts(tf.text)) {
        if (erhConsts.has(name)) {
          skippedDup++;
          continue;
        }
        erhConsts.set(name, value);
      }
    }
    if (erhPaths.length > 0) {
      log.info(
        `自定名表（*.ERH 具名常量）：${erhPaths.length} 份，收录 ${erhConsts.size} 个名字` +
          (skippedDup > 0 ? `（重名 ${skippedDup} 处按首个定义优先跳过）` : ''),
      );
    }
  }

  // 汉化词典（JP→CN）：叠加在名称表之上。缺表 / 读失败 = 空词典（名称回落原文），**不抛**。
  const jpToCn = new Map<string, string>();
  /**
   * 词典装载的**事实陈述**（TW-DICT-VISIBLE；契约 `VariableSchema.dictionary`）。
   *
   * 取值只在下面这一处既有读盘点取（**不新开读盘**）：读到 = `loaded: true`；
   * 读失败 = `loaded: false` + 归类（文件不在位 / 在位但读不动）。未传 `chsMapPath`
   * ⇒ 不陈述（`undefined`：消费方不得当成 0 条或失败）。返回值按"陈述了才带键"铺设
   * ⇒ 不走这条路的调用方（既有测试 / 无词典装配态）拿到的 schema 逐字不变。
   */
  let dictionaryStatus: VariableDictionaryStatus | undefined;
  if (chsMapPath !== undefined) {
    try {
      const tf = await io.readText(chsMapPath);
      for (const [k, v] of parseChsMap(tf.text)) jpToCn.set(k, v);
      digestParts.push(stableHash(`${chsMapPath}\u0000${tf.text}`));
      dictionaryStatus = { loaded: true, path: chsMapPath };
      log.info(`变量名汉化词典：${jpToCn.size} 条（${chsMapPath}）`);
    } catch (err) {
      // 既有 warn 一字不改（机器面读数不动）；事实同时进契约陈述，供宿主上屏
      dictionaryStatus = {
        loaded: false,
        reason: classifyDictionaryReadFailure(err),
        path: chsMapPath,
      };
      log.warn(`变量名汉化词典读取失败（跳过，名称回落原文）：${chsMapPath} — ${String(err)}`);
    }
  }
  /**
   * ZH-N 批：同一份词典的**可查通道**（只读包装，喂契约的 `slotCn`）。
   * `jpToCn` 继续只管 `lookup()` 的 `description`（既有读数一条不改）；本包装是**新增面**，
   * 词典缺席 / 读失败 ⇒ 空词典 ⇒ 所有查询恒 `undefined`（回落口径与描述轴一致：不猜）。
   */
  const chsSlots = createChsSlotDictionary(jpToCn);

  log.info(`变量字典：${tables.size} 张名称表（${[...tables.keys()].join(', ')}）`);

  /**
   * **派生族改道腿（KW-15B）**：本族一张表都没有时，按 `DERIVED_NAME_TABLE_SOURCES`
   * 借姊妹族那张**已合并完**的成品表读名字（裁决只发生在读端，不参与合并 ⇒
   * 「先 `.csv` 后 `.als`、追加不覆盖」与"首个定义优先"逐字保持）。
   *
   * 本族有名表（哪怕是一张空表）⇒ **一律用本族的**，借道绝不生效（模组自带
   * `MAXBASE.csv` 时本函数零影响）。来源族自己也没表 ⇒ `undefined`（不猜、不兜底 0，
   * 调用方照旧落 `named-index` 未知）。
   */
  const derivedTableOf = (key: string): VariableTable | undefined => {
    if (tables.has(key)) return undefined;
    const source = DERIVED_NAME_TABLE_SOURCES[key];
    return source === undefined ? undefined : tables.get(source);
  };

  // 不静默（铁律 4）：借道是否真生效，装载时就该看得见——来源族缺表 = 借不到，必须说明。
  for (const [derived, source] of Object.entries(DERIVED_NAME_TABLE_SOURCES)) {
    if (tables.has(derived)) {
      log.info(`派生族名表借道：${derived} 自有名表在位 ⇒ 不借 ${source}（登记仅作模组缺表时的兜底）`);
    } else if (tables.has(source)) {
      log.info(`派生族名表借道：${derived} 无名表 ⇒ 读 ${source} 表（${(tables.get(source) as VariableTable).byName.size} 个名字）`);
    } else {
      log.warn(`派生族名表借道：${derived} 与来源族 ${source} **都无名表** ⇒ 具名索引照旧落未知（不猜编号）`);
    }
  }

  // 输入摘要：字典由游戏 CSV 驱动，玩家改一行描述就该让下游派生缓存失效。
  // 一张都没读到也是**确定值**（区别于 undefined = "没有判据"）。
  const inputDigest = foldDigest(digestParts);

  return {
    version: '1',
    inputDigest,
    // 只在陈述了事实时才带这个键（未传 `chsMapPath` ⇒ 键不存在 ⇒ 既有消费方逐字不变）
    ...(dictionaryStatus !== undefined ? { dictionary: dictionaryStatus } : {}),
    lookup(variableName: string, index?: number | string): VariableInfo | undefined {
      const key = variableName.toUpperCase();
      // 本族表优先；本族无表才按派生登记借姊妹族的成品表（KW-15B，见 derivedTableOf 注释）
      const table = tables.get(key) ?? derivedTableOf(key);
      if (!table) return undefined;
      if (index === undefined) {
        // 家族级：游戏无机读的家族名表 → 取适配器内置策展常量（无则只给变量名）
        const label = FAMILY_LABELS[key];
        return label !== undefined ? { name: key, description: label } : { name: key };
      }
      const idxStr = String(index);
      const byIdx = table.byIndex.get(idxStr);
      if (byIdx !== undefined) {
        // 编号索引（如 CFLAG:2）→ 名称为描述（经汉化词典得中文）；resolvedIndex = 自身
        const n = Number(idxStr);
        const info: VariableInfo = {
          name: key,
          index,
          description: jpToCn.get(byIdx) ?? byIdx,
          source: table.indexSource.get(idxStr) ?? 'primary',
        };
        if (!Number.isNaN(n)) info.resolvedIndex = n;
        return withBits(info);
      }
      if (table.byName.has(idxStr)) {
        // 具名索引（如 TALENT:恋慕）→ 名称本身即描述（经汉化词典得中文）；resolvedIndex = 字典编号
        const info: VariableInfo = {
          name: key,
          index,
          description: jpToCn.get(idxStr) ?? idxStr,
          // 来源层如实上报（ALS-R1）：`.als` 给的别名 = `'append'`，主表给的 = `'primary'`。
          // 消费方（族归属）据此区分"主表的归属"与"追加表抢走的归属"；收录判定不受影响。
          source: table.nameSource.get(idxStr) ?? 'primary',
        };
        const n = Number(table.byName.get(idxStr));
        if (!Number.isNaN(n)) info.resolvedIndex = n;
        return withBits(info);
      }
      /**
       * 名称表查无 → 作者自定名表（`.ERH` 具名常量）兜底。引擎侧这条路不是"名称表"，
       * 而是"索引位是一个表达式"（`VariableEvaluator.cs:215` 只把**字面串**索引交给 CSV
       * 名称表；标识符索引按变量求值）⇒ `CFLAG:K15C_X` 与 `CFLAG:1101` 是同一个槽位。
       * 常量**不属于任何族**（同一个名字可以写在任意族后面），故此处只做"名字→编号"的
       * 换算，不宣称族归属；描述取作者原文，**不喂汉化词典**（词典键是游戏显示词，
       * 命中即误译）。名称表在前、本表在后 ⇒ 既有（含 `*.als`）读数一条都不受影响。
       * `source: 'const'`（ALS-R1）把"不宣称族归属"这条意图**交给消费方**：
       * 收录判定（拼错名核对）三层都算，族归属只认 `'primary'` → `'append'` 两层。
       */
      const constIndex = erhConsts.get(idxStr.toUpperCase());
      if (constIndex !== undefined)
        return withBits({
          name: key,
          index,
          description: idxStr,
          resolvedIndex: constIndex,
          source: 'const',
        });
      return { name: key, index };
    },
    /**
     * 枚举该族可写的索引名（KC-1；契约 `VariableSchema.names` 的 eraTW 实现）。
     *
     * 由 `byIndex`（编号 → 名，天生可枚举）直接产出：每个条目的 `name` = **索引名**
     * （作者可写的名字），`index`/`resolvedIndex` = 其编号，`source` = 该编号的来源层
     * （`.csv` 主表 / `.als` 追加名表）。无该族 → 空数组。**不改动 `lookup` 既有行为**。
     */
    names(family: string): readonly VariableInfo[] {
      const table = tables.get(family.toUpperCase());
      if (!table) return [];
      const out: VariableInfo[] = [];
      for (const [idxStr, name] of table.byIndex) {
        const n = Number(idxStr);
        const info: VariableInfo = {
          name,
          index: Number.isNaN(n) ? idxStr : n,
          source: table.indexSource.get(idxStr) ?? 'primary',
        };
        if (!Number.isNaN(n)) info.resolvedIndex = n;
        out.push(info);
      }
      return out;
    },
    /**
     * 家族头中文别名（D2；契约 `VariableSchema.familyAlias` 的 eraTW 实现）。
     * 表层输入别名 → 引擎族头（`现在` → `NOWEX`）；**未登记 ⇒ `undefined`（不猜）**。
     */
    familyAlias(name: string): string | undefined {
      return FAMILY_ALIASES[name];
    },
    /**
     * 家族头中文别名的反向（D2；契约 `VariableSchema.familyAliasReverse`）。
     * 引擎族头 → 表层中文别名（`NOWEX` → `现在`）；**未登记 ⇒ `undefined`（不猜）**。
     * 引擎标识符大小写不敏感 ⇒ 键统一大写后查。
     */
    familyAliasReverse(family: string): string | undefined {
      return FAMILY_ALIASES_REVERSE[family.toUpperCase()];
    },
    /**
     * 槽位名的 JP→CN 汉化查询（ZH-N；契约 `VariableSchema.slotCn` 的 eraTW 实现）。
     *
     * 数据源 = 游戏自带名词典（`plugins/tw_csv_chs.xml`，与 `description` 轴**同一份**，
     * 装载顺序也同一）。**查不到 ⇒ `undefined`**：绝不把原文返回冒充命中——那会让调用方
     * 以为"这一行已经是中文"，正好掩盖了"词典缺这一条"。
     *
     * 两段裁决（批 F 口径「数字索引也能查到槽位中文名」的唯一合法实现——编号→原名
     * 只住在名称表，糖层拿不到，也**不许**自己拼第二份）：
     * 1. **原名直查**：`jpName` 是显示词（`噴乳`）⇒ 扁平词典直查，族头不参与裁决
     *    （本词典键侧无族维度，引擎 `MAP_FROMXML` 装出的就是一张平表）；
     * 2. **编号换算**：`jpName` 是纯数字且词典直查未中 ⇒ 取 `engineFamilyUpper` 的
     *    名称表 `byIndex`（**首个定义优先**的 CSV/`.als`/字典包合并表）得原名，再过同一
     *    词典；该族无表 / 编号不在表 / 原名不在词典 ⇒ `undefined`（**不猜**，退化由
     *    消费方计数）。
     * **不做**任何"查不到就换个族 / 换个写法再猜一次"的兜底。
     */
    slotCn(engineFamilyUpper: string, jpName: string): string | undefined {
      const direct = chsSlots.cnForJp(jpName);
      if (direct !== undefined) return direct;
      const idx = normalizeSlotKey(jpName);
      if (!/^\d+$/.test(idx)) return undefined;
      const jp = tables.get(engineFamilyUpper.toUpperCase())?.byIndex.get(idx);
      return jp === undefined ? undefined : chsSlots.cnForJp(jp);
    },
  };
}
