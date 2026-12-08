import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import { mainExclude } from './tools/perf-suite.mjs';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));
/** 仓库根（本文件所在目录）；分池扫描以它为锚，与 `--config` 的调用目录无关 */
const rootDir = fileURLToPath(new URL('.', import.meta.url));

export const config = defineConfig({
  resolve: {
    extensions: ['.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs', '.cjs', '.json'],
    alias: {
      // 契约层零依赖叶子：**排在桶之前**（alias 口径是「等于 find」或「以 find + / 开头」）
      '@kojo/plugin-api/eol': r('./packages/plugin-api/src/eol.ts'),
      // 通用自绘下拉是叶子：排在桶之前，且只由插件按需直引（不进开机静态图）
      '@kojo/plugin-api/ui-combobox': r('./packages/plugin-api/src/ui-combobox.ts'),
      // ERB 词法判据叶子：同一条裸 node 约束（erb-parser/scanner.ts 只再导出它，见该叶子头注）
      '@kojo/plugin-api/erb-lexical': r('./packages/plugin-api/src/erb-lexical.ts'),
      '@kojo/plugin-api': r('./packages/plugin-api/src/index.ts'),
      // 路 B 新包：能力面 registry（零外部依赖，tests 经本 alias 解析到源）
      '@kojo/mcp-host': r('./packages/mcp-host/src/index.ts'),
      // LAU-D4 车②：表层↔原生双向映射表的读表面**只走这条懒边**（包 `exports` 新叶，
      // 不进 `src/index.ts` 桶——PS-10 预算顶格，见 `kojo-core/src/surface-map.ts` 头注）。
      // 叶子必须排在桶之前（alias 口径是「等于 find」或「以 find + / 开头」）。
      '@kojo/kojo-core/surface-map': r('./packages/kojo-core/src/surface-map.ts'),
      '@kojo/kojo-core': r('./packages/kojo-core/src/index.ts'),
      // 语言面库：叶子**必须排在桶之前**（alias 的匹配口径是「等于 find」或
      // 「以 `find + /` 开头」，桶在前会把 `/constants` 也吃掉）。
      '@kojo/kojo-lang/constants': r('./packages/kojo-lang/src/constants.ts'),
      '@kojo/kojo-lang/name-chars': r('./packages/kojo-lang/src/name-chars.ts'),
      '@kojo/kojo-lang/interpolation': r('./packages/kojo-lang/src/interpolation.ts'),
      '@kojo/kojo-lang/declarations': r('./packages/kojo-lang/src/declarations.ts'),
      '@kojo/kojo-lang/sourcemap': r('./packages/kojo-lang/src/sourcemap.ts'),
      '@kojo/kojo-lang/expand-view': r('./packages/kojo-lang/src/expand-view.ts'),
      '@kojo/kojo-lang/symbols': r('./packages/kojo-lang/src/symbols.ts'),
      '@kojo/kojo-lang/definition': r('./packages/kojo-lang/src/definition.ts'),
      '@kojo/kojo-lang/inlay': r('./packages/kojo-lang/src/inlay.ts'),
      // B3c 车道 2：补全 / 悬停的判据叶子（同样必须排在桶之前）。
      '@kojo/kojo-lang/completion': r('./packages/kojo-lang/src/completion.ts'),
      '@kojo/kojo-lang/completion-snippets': r('./packages/kojo-lang/src/completion-snippets.ts'),
      '@kojo/kojo-lang/hover': r('./packages/kojo-lang/src/hover.ts'),
      '@kojo/kojo-lang/event-sites': r('./packages/kojo-lang/src/event-sites.ts'),
      // B5b C 类第三车：XML 开标签的属性词法（原宿主 `monaco/kojo-xml-providers.ts` 里那枚
      // 三条腿共用的 `attrsOnLine`）进包；宿主与插件侧的事件三格投影都引这一枚叶子。
      '@kojo/kojo-lang/xml-attrs': r('./packages/kojo-lang/src/xml-attrs.ts'),
      '@kojo/kojo-lang/adapter-source': r('./packages/kojo-lang/src/adapter-source.ts'),
      '@kojo/kojo-lang/expand-compile': r('./packages/kojo-lang/src/expand-compile.ts'),
      // B3d：签名帮助 / 格式化的判据叶子（同样必须排在桶之前）。
      '@kojo/kojo-lang/signature': r('./packages/kojo-lang/src/signature.ts'),
      '@kojo/kojo-lang/format': r('./packages/kojo-lang/src/format.ts'),
      // B3e：查找引用 / 改名的判据叶子（同样必须排在桶之前）。
      '@kojo/kojo-lang/references': r('./packages/kojo-lang/src/references.ts'),
      '@kojo/kojo-lang/rename': r('./packages/kojo-lang/src/rename.ts'),
      // B3f：同符号高亮 / 结构化扩选的判据叶子（同样必须排在桶之前）。
      '@kojo/kojo-lang/highlight': r('./packages/kojo-lang/src/highlight.ts'),
      '@kojo/kojo-lang/selection-range': r('./packages/kojo-lang/src/selection-range.ts'),
      // B3g：行上注解的判据叶子（同样必须排在桶之前）。
      '@kojo/kojo-lang/codelens': r('./packages/kojo-lang/src/codelens.ts'),
      // B3h：折叠区间判据的叶子（同样必须排在桶之前）。
      '@kojo/kojo-lang/folding': r('./packages/kojo-lang/src/folding.ts'),
      // B3 语义收口：结构化着色判据叶子（排在桶之前）。
      '@kojo/kojo-lang/semantic': r('./packages/kojo-lang/src/semantic.ts'),
      // B3j：一键迁移 code action 的判据叶子（同样必须排在桶之前）。
      '@kojo/kojo-lang/code-actions': r('./packages/kojo-lang/src/code-actions.ts'),
      // B3 收口最后一格：文档级诊断判据 + 一次编译两处消费的成品交接（同样排在桶之前）。
      '@kojo/kojo-lang/diagnostics': r('./packages/kojo-lang/src/diagnostics.ts'),
      '@kojo/kojo-lang/diagnostic-result': r('./packages/kojo-lang/src/diagnostic-result.ts'),
// SDK-B5b 车 C（2026-10-31）：调用层级判据整块进包（同样排在桶之前）。
      '@kojo/kojo-lang/call-hierarchy': r('./packages/kojo-lang/src/call-hierarchy.ts'),
      // B5b C 类第二车：方言体检判据（原宿主 `monaco/kojo2-dialect-lint.ts`）进包（同样排在桶之前）。
      '@kojo/kojo-lang/dialect-lint': r('./packages/kojo-lang/src/dialect-lint.ts'),
      '@kojo/kojo-sdk/semantic-roles': r('./packages/kojo-sdk/src/semantic-roles.ts'),
      '@kojo/kojo-sdk/structure-protocol': r('./packages/kojo-sdk/src/structure-protocol.ts'),
      '@kojo/kojo-sdk/contracts': r('./packages/kojo-sdk/src/contracts.ts'),
      '@kojo/kojo-sdk': r('./packages/kojo-sdk/src/index.ts'),
      '@kojo/kojo-lang/theme-rules': r('./packages/kojo-lang/src/theme-rules.ts'),
      '@kojo/kojo-lang/lexicon': r('./packages/kojo-lang/src/lexicon.ts'),
      '@kojo/kojo-lang/monarch': r('./packages/kojo-lang/src/monarch.ts'),
      '@kojo/kojo-lang/language-config': r('./packages/kojo-lang/src/language-config.ts'),
      // B3i：缩进 / 回车判据叶子（排在桶之前；宿主 `monaco/kojo2-indent.ts` 只引这一枚）。
      '@kojo/kojo-lang/indent': r('./packages/kojo-lang/src/indent.ts'),
      '@kojo/kojo-lang/monaco-theme': r('./packages/kojo-lang/src/monaco-theme.ts'),
      '@kojo/kojo-lang': r('./packages/kojo-lang/src/index.ts'),
      // LAU-4 ERB 语言面库（2026-10-30）：叶子**排在桶之前**（理由同 kojo-lang：alias 的
      // 匹配口径是「等于 find」或「以 `find + /` 开头」，桶在前会把 `/highlight` 也吃掉）。
      '@kojo/erb-lang/constants': r('./packages/erb-lang/src/constants.ts'),
      '@kojo/erb-lang/enter': r('./packages/erb-lang/src/enter.ts'),
      '@kojo/erb-lang/highlight': r('./packages/erb-lang/src/highlight.ts'),
      '@kojo/erb-lang/selection-range': r('./packages/erb-lang/src/selection-range.ts'),
      '@kojo/erb-lang/signature': r('./packages/erb-lang/src/signature.ts'),
      '@kojo/erb-lang': r('./packages/erb-lang/src/index.ts'),
      // ERB 引擎词表库（2026-10-30 ERB-VOCAB 批）：同样是叶子在前、桶在后。
      '@kojo/erb-vocab/control-flow': r('./packages/erb-vocab/src/control-flow.ts'),
      '@kojo/erb-vocab/directives': r('./packages/erb-vocab/src/directives.ts'),
      '@kojo/erb-vocab': r('./packages/erb-vocab/src/index.ts'),
      // 语言层共用词表（LAU-3b 解耦批）：叶子同样必须排在桶之前。
      '@kojo/kojo-vocab/keywords': r('./packages/kojo-vocab/src/keywords.ts'),
      '@kojo/kojo-vocab/system-functions': r('./packages/kojo-vocab/src/system-functions.ts'),
      '@kojo/kojo-vocab/identifier-chars': r('./packages/kojo-vocab/src/identifier-chars.ts'),
      '@kojo/kojo-vocab/engine-globals': r('./packages/kojo-vocab/src/engine-globals.ts'),
      '@kojo/kojo-vocab/statement-functions': r('./packages/kojo-vocab/src/statement-functions.ts'),
      '@kojo/kojo-vocab/blank-charset': r('./packages/kojo-vocab/src/blank-charset.ts'),
      '@kojo/kojo-vocab/sugar-ident': r('./packages/kojo-vocab/src/sugar-ident.ts'),
      '@kojo/kojo-vocab/types': r('./packages/kojo-vocab/src/types.ts'),
      '@kojo/kojo-vocab/lexer': r('./packages/kojo-vocab/src/lexer.ts'),
      '@kojo/kojo-vocab/formatter': r('./packages/kojo-vocab/src/formatter.ts'),
      '@kojo/kojo-vocab/enter': r('./packages/kojo-vocab/src/enter.ts'),
      '@kojo/kojo-vocab/engine': r('./packages/kojo-vocab/src/engine.ts'),
      '@kojo/kojo-vocab/native-hover': r('./packages/kojo-vocab/src/native-hover.ts'),
      '@kojo/kojo-vocab/native-marks': r('./packages/kojo-vocab/src/native-marks.ts'),
      '@kojo/kojo-vocab': r('./packages/kojo-vocab/src/index.ts'),
      '@kojo/kojo-conformance': r('./packages/kojo-conformance/src/index.ts'),
      '@kojo/kojo-project-kit': r('./packages/kojo-project-kit/src/index.ts'),
      '@kojo/kernel': r('./packages/kernel/src/index.ts'),
      '@kojo/plugin-erb-parser': r('./packages/plugins/erb-parser/src/index.ts'),
      // kojo1 退场批拆出的新包（`bootstrap.ts:407` 的懒边无条件 import 它）：
      // 漏登记本表 ⇒ 任何 import `bootstrap.ts` 的测试都**整份收集失败**（2026-12-06 实测
      // 9 个测试文件 `Failed to resolve import`），测面凭空少掉一片。
      '@kojo/plugin-ui-kojo-new-file': r('./packages/plugins/ui-kojo-new-file/src/new-file-plugin.ts'),
      // LAU-D4 车②：eraTW 的表层↔原生映射表走**懒边**（包 `exports` 新叶，不进 `src/index.ts`
      // 桶——PS-10 开机图预算顶格）。叶子必须排在桶之前（alias 口径见上面 kojo-lang 那段注释）。
      '@kojo/plugin-eratw-adapter/kojo2-surface-map': r('./packages/plugins/eratw-adapter/src/kojo2/surface-map.ts'),
      '@kojo/plugin-eratw-adapter': r('./packages/plugins/eratw-adapter/src/index.ts'),
      // 2.0 面叶子（SDK B5 收尾）：conformance 第二列改走包面，不再按相对路径直捅别人的 src。
      // 叶子排在桶之前——将来若给本包加桶别名，这两行必须留在它上面（B3c 就加了一枚桶）。
      '@kojo/plugin-erafl-adapter/kojo2': r('./packages/plugins/erafl-adapter/src/kojo2/index.ts'),
      // B3c 车道 2：搬进 `packages/kojo-lang/tests` 的补全闸要拿 eraFL 的 adapter 做
      // "同一份文本、两个方言"的对拍（原在 `packages/app/tests` 时靠 app 的 node_modules 解析，
      // 换到 kojo-lang 就没有那枚 workspace 链接了）；与上面 `plugin-eratw-adapter` 同一条路。
      '@kojo/plugin-erafl-adapter': r('./packages/plugins/erafl-adapter/src/index.ts'),
      // B5b C 类第三车：kojo XML 方言事件面判据（原宿主 `monaco/kojo-xml-{dialect,event-sites}.ts`）
      // 进 `@kojo/plugin-ui-kojo-xml`；宿主 marker 装配与 `app/tests/kojo-xml-dialect.test.ts`
      // 走这两枚子路径（桶里有面板的 React 面，语言腿不引桶）。
      '@kojo/plugin-ui-kojo-xml/kojo-xml-dialect': r('./packages/plugins/ui-kojo-xml/src/kojo-xml-dialect.ts'),
      '@kojo/plugin-ui-kojo-xml/kojo-xml-event-sites': r('./packages/plugins/ui-kojo-xml/src/kojo-xml-event-sites.ts'),
      '@kojo/plugin-eraakumamaid-adapter': r('./packages/plugins/eraakumamaid-adapter/src/index.ts'),
      '@kojo/plugin-erakoumakan-adapter': r('./packages/plugins/erakoumakan-adapter/src/index.ts'),
      '@kojo/plugin-erasqc-adapter': r('./packages/plugins/erasqc-adapter/src/index.ts'),
      '@kojo/plugin-eratohok-adapter': r('./packages/plugins/eratohok-adapter/src/index.ts'),
      '@kojo/plugin-eraav-adapter': r('./packages/plugins/eraav-adapter/src/index.ts'),
      '@kojo/plugin-eratohoreverse-adapter': r('./packages/plugins/eratohoreverse-adapter/src/index.ts'),
      '@kojo/plugin-convention-linter': r('./packages/plugins/convention-linter/src/index.ts'),
      // PS10-LEAK 批：任务表工厂的包叶子（**必须排在桶之前**——alias 口径是「等于 find」
      // 或「以 find + / 开头」，桶在前会把 `/offload` 一起吃掉，单测当场 `Cannot find package`）。
      '@kojo/plugin-condition-extractor/offload': r('./packages/plugins/condition-extractor/src/offload.ts'),
      '@kojo/plugin-condition-extractor': r('./packages/plugins/condition-extractor/src/index.ts'),
      '@kojo/plugin-sav-parser': r('./packages/plugins/sav-parser/src/index.ts'),
      '@kojo/plugin-state-replay': r('./packages/plugins/state-replay/src/index.ts'),
      '@kojo/plugin-kojo-sugar': r('./packages/plugins/kojo-sugar/src/index.ts'),
      '@kojo/plugin-kojo-lang': r('./packages/plugins/kojo-lang/src/index.ts'),
      // LAU-4：ERB 语言面的供方插件（同符号高亮 / 结构化扩选两条腿）。
      '@kojo/plugin-erb-lang': r('./packages/plugins/erb-lang/src/index.ts'),
      '@kojo/plugin-kojo-market': r('./packages/plugins/kojo-market/src/index.ts'),
      '@kojo/plugin-ui-condition-matrix': r('./packages/plugins/ui-condition-matrix/src/index.ts'),
      '@kojo/plugin-ui-convention-report': r('./packages/plugins/ui-convention-report/src/index.ts'),
      '@kojo/plugin-ui-state-replay': r('./packages/plugins/ui-state-replay/src/index.ts'),
      '@kojo/plugin-ui-kojo-navigator': r('./packages/plugins/ui-kojo-navigator/src/index.ts'),
      '@kojo/plugin-ui-archive-browser': r('./packages/plugins/ui-archive-browser/src/index.ts'),
      '@kojo/plugin-ui-value-looker': r('./packages/plugins/ui-value-looker/src/index.ts'),
      '@kojo/plugin-ui-snapshot-injector': r('./packages/plugins/ui-snapshot-injector/src/index.ts'),
      '@kojo/plugin-ui-sugar-lift': r('./packages/plugins/ui-sugar-lift/src/index.ts'),
      '@kojo/plugin-ui-sugar-preview': r('./packages/plugins/ui-sugar-preview/src/index.ts'),
      '@kojo/plugin-ui-sugar-editor/new-file': r('./packages/plugins/ui-sugar-editor/src/new-file-plugin.ts'),
      '@kojo/plugin-ui-sugar-editor': r('./packages/plugins/ui-sugar-editor/src/index.ts'),
      '@kojo/plugin-ui-market': r('./packages/plugins/ui-market/src/index.ts'),
    },
  },
  test: {
    // tools/tests = 仓库 node 验收工具自己的纯逻辑护栏（产物落点 / 语料盘写入门禁）；
    // 只有 tsconfig include 里的 packages/** 才进 tsc，故这一支不经 root typecheck。
    include: ['packages/**/tests/**/*.test.ts', 'packages/**/tests/**/*.test.tsx', 'tools/tests/**/*.test.ts'],
    // 墙钟计时用例**不在本池跑**：并行池里计时用例互相饿死 = CI 随机红（分池判据见 tools/perf-suite.mjs）。
    // vitest 里显式写 exclude 会覆盖默认值，所以默认那三项由 mainExclude() 自己列全。
    exclude: [...mainExclude(rootDir)],
    environment: 'node',
    // 20s 在 1121 文件 / 19k 用例的并行池里不够：mcp-health 这类要 spawn 子进程 +
    // buildInventory 的用例单跑 ~3–22s，满载时 GC/调度抖动会把它顶过 20s（2026-12-08
    // 两次全量各随机红 3–4 条，单跑全绿）。提到 60s：正常用例命中即退，不拖慢任何
    // 绿灯；只是把"假红"的随机性收掉，断言本身一格不放宽。
    testTimeout: 60000,
  },
});

/** 计时池（`vitest.perf.config.ts`）直接复用这一个对象，杜绝两份 alias 漂移 */
export default config;
