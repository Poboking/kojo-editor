import type { FileEncoding, TextFile } from '@kojo/plugin-api';

/**
 * 显式编码读写（批次十 S2）。
 *
 * 编辑器此前的编码判据只有一条：**读时探测**。探测再好也会在两种现场认错——
 * ①同一个 GBK 文件被三族评分判成 Shift-JIS；②作者自己知道这份文件是什么编码。
 * 这两类现场需要的是"**按我指定的编码看 / 存**"，而不是让探测再猜一次。
 *
 * 本模块只做三件事（纯接线，编码/换行/写域判定全在内核单源）：
 * - {@link listEncodings}：可选编码清单（与 `@kojo/plugin-api` 的 `FileEncoding` 逐项对齐）；
 * - `reopenWithEncoding`：按指定编码重读盘上字节 → 把对应 Monaco model 的内容换成新解读，
 *   并把内核编码判据改成这份编码（下一次保存不回退到旧探测编码）；
 * - `saveWithEncoding`：取 model 文本 → 按目标编码编字节（内核 `encodeForSave`，保换行 /
 *   补 BOM）→ 走内核 `writeBytes`（合法写入域 + 原子写）→ `adoptEncoding` 同步内核判据。
 *
 * 2026-12（C-1 编码闭环）另加**保存失败的一个出口**：{@link isUnencodableError} /
 * {@link unencodableSaveNotice} / {@link writeTextWithEncoding}。此前"文本里有目标编码表示
 * 不了的字符"只在保存那一刻炸成一句 error toast，作者既不知道错在哪、也不知道下一步做什么
 * （改文本？换编码？换文件？）。现在那一刻直接给唯一的确定安全动作：**把这份文件转为 UTF-8**。
 *
 * **不新增写盘通道**：写只经 `FileIO.writeBytes`，写允许域与第二道闸照旧由内核/宿主把关。
 * 也不碰 `readText` / `writeText` 的既有签名与「保编码 / 保换行」不变量——本模块是旁路能力。
 */

/** 编码菜单的一项（`id` 直接进内核显式编码入口，`label` 只给人看） */
export interface EncodingOption {
  readonly id: FileEncoding;
  readonly label: string;
}

/** 展示序 = `FileEncoding` 全集；`Record` 保证新增字面量时这里必须补一行（类型层面不会漏） */
const ENCODING_ORDER: readonly FileEncoding[] = [
  'utf-8',
  'utf-8-bom',
  'shift_jis',
  'gbk',
  'gb18030',
  'big5',
  'utf-16le',
  'utf-16be',
];

const ENCODING_LABELS: Record<FileEncoding, string> = {
  'utf-8': 'UTF-8',
  'utf-8-bom': 'UTF-8 (BOM)',
  shift_jis: 'Shift-JIS（日文）',
  gbk: 'GBK（简体中文）',
  gb18030: 'GB18030（大字符集）',
  big5: 'Big5（繁体中文）',
  'utf-16le': 'UTF-16 LE',
  'utf-16be': 'UTF-16 BE',
};

/** 可选编码清单（顺序固定；`id` 即内核 `FileEncoding`） */
export function listEncodings(): EncodingOption[] {
  return ENCODING_ORDER.map((id) => ({ id, label: ENCODING_LABELS[id] }));
}

/** 运行时校验：未知编码直接报错（与内核同一句原话口径，绝不静默按别的编码写） */
function assertKnownEncoding(encoding: FileEncoding): void {
  // 不能用 `encoding in ENCODING_LABELS`：普通对象字面量连原型链一起认，
  // `toString` / `constructor` / `__proto__` 会被当成合法编码写下去。
  // 白名单直接取 ENCODING_ORDER——菜单与校验从此共用同一份全集，新增编码不会两处漂移。
  if (!ENCODING_ORDER.includes(encoding)) {
    throw new Error(`不支持的编码：${String(encoding)}（可选：${ENCODING_ORDER.join(' / ')}）`);
  }
}

/* ------------------------------ 注入端口 ------------------------------ */

/**
 * 本模块用到的 IO 面（`kernel.io` 的结构子集）。
 * 三个显式编码方法在契约里是**可选能力**（additive）：缺席时调用方得到一句明确报错，
 * 而不是退回探测（那正是本功能要消除的猜测）。
 */
export interface EncodingIoPort {
  writeBytes(path: string, data: Uint8Array): Promise<void>;
  readTextWithEncoding?: (path: string, encoding: FileEncoding) => Promise<TextFile>;
  encodeForSave?: (path: string, text: string, encoding: FileEncoding) => Promise<Uint8Array>;
  adoptEncoding?: (path: string, encoding: FileEncoding, bytes: Uint8Array) => void;
}

/**
 * 本模块用到的 model 面（`editorModelPool` 的结构子集）：
 * `liveModel` 只答**开着的标签**（PS-12-C 口径，冷档件不算），正合"重开当前文件"的语义。
 */
export interface EncodingModelPort {
  getValue(): string;
  setValue(text: string): void;
  getAlternativeVersionId(): number;
}

export interface EncodingModelPoolPort {
  liveModel(path: string): EncodingModelPort | undefined;
  setBaseline(path: string, version: number): void;
  setSavedBase(path: string, text: string): void;
}

export interface EncodingActionsDeps {
  /** 真身 = `kernel.io`（写域 / 原子写 / 缓存同步都在内核） */
  readonly io: EncodingIoPort;
  /** 真身 = `editorModelPool`（活动 model 的单源） */
  readonly models: EncodingModelPoolPort;
}

export interface EncodingActions {
  /**
   * 按指定编码重开当前文件：读盘字节 → 显式解码 → 替换 model 内容。
   *
   * 重开后的内容就是"盘上真相在指定编码下的样子"：基线/磁盘快照同步推进，
   * 于是标签立刻干净、保存时不把未改动的行当成编辑写回。
   *
   * @throws 文件未在本编辑器中打开，或 IO/model 实现缺少对应的显式编码能力
   */
  reopenWithEncoding(path: string, encoding: FileEncoding): Promise<TextFile>;
  /**
   * 按指定编码保存当前文件（model 当前文本）：编字节 → `writeBytes` → 内核判据跟随。
   * 落盘成功后才推进基线；失败原样上抛（调用方做可见提示）。
   *
   * @throws 文件未在本编辑器中打开，或 IO 实现缺少显式编码能力
   */
  saveWithEncoding(path: string, encoding: FileEncoding): Promise<void>;
}

function missingCapability(name: string): Error {
  return new Error(`当前 IO 实现不支持显式编码读写（缺少 ${name}；需要桌面壳/新版内核）`);
}

/* ------------------------- 不可表示字符：识别与出口 ------------------------- */

/**
 * Rust 拒写文案里的**稳定标记**（C-1，2026-12）。
 *
 * 出处唯一：`packages/app/src-tauri/src/lib.rs` 的 `encode_string_of` —— 目标编码编不动
 * 某个字符时 `had_errors` 为真，那里**拒绝写盘**并给出「内容含 X 无法表示的字符…」。
 * 之所以按子串识别而不是新造错误码：这条拒绝发生在 Rust 侧、穿过 IPC 只剩一句人话
 * （`errorText` 拿到的就是它），TS 这一侧没有类型化的错误对象可用。标记取那句人话里
 * 语义最不可替换的一段，文案改写时这条闸会红（`encoding-unencodable.test.ts` 钉着它）。
 */
export const UNENCODABLE_ERROR_MARKER = '无法表示的字符';

/**
 * 这条保存失败是不是「文本里有目标编码表示不了的字符」。
 *
 * 为什么要单独认出来：这类失败和"没权限 / 只读 / 文件被占用"**性质完全不同**——
 * 前者的错在文本本身，作者改一个字就能存；后者要改授权或关掉占着文件的程序。
 * 以前两类共用一句 error toast（作者看到"内容含…无法表示的字符"也不知道下一步做什么），
 * 现在它有自己的出口：**把这份文件转成 UTF-8**（内容零损失，只是编码身份改变）。
 */
export function isUnencodableError(message: string): boolean {
  return message.includes(UNENCODABLE_ERROR_MARKER);
}

/** 「写不进当前编码」那条通知的文案与动作名（纯函数，两处消费方读同一份） */
export interface UnencodableSaveNotice {
  /** 通知正文：说清"错在文本"、"为什么拒写"、"下一步点哪儿" */
  readonly message: string;
  /** 动作按钮名（点下去 = 转 UTF-8 并写盘） */
  readonly actionLabel: string;
}

/** 动作名（导出给测试与文案闸：按钮名不许在两处各写一遍） */
export const UNENCODABLE_CONVERT_LABEL = '转为 UTF-8 保存';

/**
 * 保存被"不可表示字符"拒写时给作者的那一条通知（C-1）。
 *
 * 口径：**不猜是哪个字符**（Rust 只说"有"，说不出第几行第几列；要精确到位置得另开一条
 * 探测命令，本批不做）——但必须给出**唯一确定安全的下一步**。转 UTF-8 是零损失的：
 * 内容逐字不变，只是文件从此按 UTF-8 存（引擎读 UTF-8 与读 Shift-JIS 同样认）。
 */
export function unencodableSaveNotice(path: string): UnencodableSaveNotice {
  return {
    message:
      `「${path}」里有当前文件编码写不进去的字符（例如 Emoji 或生僻字），` +
      `为免写成乱码已拒绝保存。把这份文件转为 UTF-8 就能存下来——内容一个字都不会变。`,
    actionLabel: UNENCODABLE_CONVERT_LABEL,
  };
}

/**
 * 按**指定编码**把一份文本写回同一路径（编码 → 写盘 → 内核判据跟随）。
 *
 * 三段判据全在内核单源，这里只按序调用：`encodeForSave`（编不动就抛，绝不静默换字符）、
 * `writeBytes`（写允许域 + 原子写）、`adoptEncoding`（把编码判据纠正成刚写的这一档，
 * 下一次 preserve 保存才不会回退到旧探测编码）。
 *
 * **不新增写盘通道**：仍只经 `writeBytes`，写域与第二道闸照旧由内核/宿主把关。
 *
 * @throws 编码不支持（内核原话）、文本含该编码表示不了的字符（内核原话）、写域拒绝
 */
export async function writeTextWithEncoding(
  io: EncodingIoPort,
  path: string,
  text: string,
  encoding: FileEncoding,
): Promise<void> {
  assertKnownEncoding(encoding);
  const encode = io.encodeForSave;
  const adopt = io.adoptEncoding;
  if (encode === undefined) throw missingCapability('encodeForSave');
  if (adopt === undefined) throw missingCapability('adoptEncoding');
  const bytes = await encode.call(io, path, text, encoding);
  await io.writeBytes(path, bytes);
  adopt.call(io, path, encoding, bytes);
}

function requireLiveModel(
  models: EncodingModelPoolPort,
  path: string,
): EncodingModelPort {
  const model = models.liveModel(path);
  if (model === undefined) {
    throw new Error(`文件未在编辑器中打开，无法按显式编码处理：${path}`);
  }
  return model;
}

/** 装配三个动作（依赖注入；真身在壳层传 `kernel.io` + `editorModelPool`） */
export function createEncodingActions(deps: EncodingActionsDeps): EncodingActions {
  const { io, models } = deps;

  return {
    async reopenWithEncoding(path, encoding) {
      assertKnownEncoding(encoding);
      const readWith = io.readTextWithEncoding;
      if (readWith === undefined) throw missingCapability('readTextWithEncoding');
      // 先读盘、再取 model：读失败（文件被删/无权限）时一个字节都不动编辑器内容
      const tf = await readWith.call(io, path, encoding);
      const model = requireLiveModel(models, path);
      // 替换内容 = 把"按新编码解读的盘上真相"灌进现有 model（URI/词法/分屏引用全部保留）；
      // 随后把基线与磁盘快照推进到这份内容：切换本身不算编辑，标签不该因此变脏。
      model.setValue(tf.text);
      models.setBaseline(path, model.getAlternativeVersionId());
      models.setSavedBase(path, tf.text);
      return tf;
    },

    async saveWithEncoding(path, encoding) {
      assertKnownEncoding(encoding);
      const model = requireLiveModel(models, path);
      const text = model.getValue();
      // 文本 → 目标编码字节（内核保换行、UTF-16 补 BOM）→ 内核写通道（写域 + 原子写）
      // → 内核编码判据跟随（GBK 可能被判成 Shift-JIS，用刚写的字节纠正）
      await writeTextWithEncoding(io, path, text, encoding);
      // 落盘成功才推进基线：失败的保存必须保持"脏"，由调用方提示后重试。
      models.setBaseline(path, model.getAlternativeVersionId());
      models.setSavedBase(path, text);
    },
  };
}
