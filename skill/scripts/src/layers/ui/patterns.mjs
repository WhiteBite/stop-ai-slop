export const UI_EXT_RE = /\.(?:html|htm|css|scss|jsx|tsx|vue|svelte|astro|svg)$/i

export const ALLOW_DIRECTIVE_RE = /(?:data-slop-allow=["']([^"']+)["']|--slop-allow\s*:\s*([^;}\n]+)|slop-allow\s*:\s*([^*\n]+)|stop-ai-slop-ignore-(?:line|next-line|file)(?:\s+([a-z0-9_/, -]+))?)/i
export const REFLEX_OVERRIDE_RE = /reflex-override\s*:\s*([a-z0-9_/,-]+(?:\s*,\s*[a-z0-9_/,-]+)*)\s+(?:—|--|-|:)\s*(\S.+?)(?:\*\/|$)/i

export const PLACEHOLDER_RE = /\blorem\s+ipsum\b|picsum\.photos|pravatar\.cc|via\.placeholder|placehold\.co\b|placehold\.it\b|\bdummyimage\b|<img\b[^>]*\bsrc\s*=\s*["']\s*["']/i
export const PLACEHOLDER_NAME_RE = /\b(?:John|Jane)\s+Doe\b/i
export const TODO_WORD_RE = /\b(?:TODO|FIXME)\b/
export const TODO_LINE_COMMENT_RE = /\/\//
export const TODO_TEXT_RE = />[^<>\n]*\b(?:TODO|FIXME)\b[^<>\n]*</
export const LINE_TODO_RE = /^\s*(?:TODO|FIXME)\b/
export const HTML_DOC_RE = /<html\b/i
export const HTML_TAG_FULL_RE = /<html\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi
export const META_TAG_RE = /<meta\b[^>]*>/gi
export const META_NAME_ATTR_RE = /(?:^|\s)name\s*=\s*["']?([A-Za-z-]+)["']?/i
export const META_CONTENT_ATTR_RE = /(?:^|\s)content\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i
export const VP_USER_SCALABLE_RE = /(?:^|[;,])\s*user-scalable\s*=\s*no\b/i
export const VP_MAX_SCALE_RE = /(?:^|[;,])\s*maximum-scale\s*=\s*([0-9]+(?:\.[0-9]+)?)/i
export const DEAD_LINK_RE = /<(?:a|button|area)\b[^>]*\bhref\s*=\s*\{?["'](?:\s*|#|javascript\s*:\s*void\s*\(\s*0*\s*\)\s*)["']\}?/gi
export const HREF_VALUE_RE = /\bhref\s*=\s*\{?["']([\s\S]*?)["']\}?/i
export const INPUT_TAG_RE = /<input\b[^>]*>/gi
export const INPUT_PLACEHOLDER_RE = /(?:^|\s)placeholder\s*=/i
export const INPUT_NAME_RE = /(?:^|\s)(?:aria-label|aria-labelledby|title)\s*=/i
export const INPUT_ID_RE = /(?:^|\s)id\s*=\s*(?:["']([^"']+)["']|\{\s*["']([^"']+)["']\s*\})/i
export const INPUT_TYPE_HIDDEN_RE = /(?:^|\s)type\s*=\s*["']hidden["']/i
export const LABEL_TAG_RE = /<label\b[^>]*>/gi
export const LABEL_FOR_RE = /\b(?:for|htmlFor)\s*=\s*(?:["']([^"']+)["']|\{\s*["']([^"']+)["']\s*\})/i
export const MOTION_ALL_RE = /\b(?:transition(?:-property)?|will-change)\s*:\s*all\b/i
export const MOTION_LAYOUT_RE = /\btransition(?:-property)?\s*:[^;}\n]*\b(?:width|height|top|left|right|bottom|margin|padding)\b/i

export const GRADIENT_TEXT_RE = /(?:bg-clip-text[^"'\n]*text-transparent|text-transparent[^"'\n]*bg-clip-text|-webkit-background-clip\s*:\s*text)/i
export const PURPLE_WASH_RE = /\b(?:from-(?:purple|indigo|violet)-[4-7]00[^"'\n]*to-(?:indigo|purple|fuchsia|pink)-[4-7]00|linear-gradient\([^)]*(?:#(?:6366f1|8b5cf6|a855f7|7c3aed|4f46e5)|purple|indigo)[^)]*(?:#(?:6366f1|8b5cf6|a855f7|7c3aed|4f46e5|ec4899)|indigo|violet|fuchsia))/i
export const CARD_STRIPE_RE = /\bborder-l-[248]\b[^"'\n]*\brounded\b|\brounded\b[^"'\n]*\bborder-l-[248]\b/
export const BOUNCE_BEZIER_RE = /cubic-bezier\(\s*[\d.]+\s*,\s*(?:-0\.\d+|1\.[2-9]\d*)\s*,/
export const NEON_GLOW_RE = /box-shadow\s*:[^;}\n]*\b0(?:px)?\s+0(?:px)?\s+(?:[3-9]\d|\d{3,})px\b/i
export const BIG_RADIUS_RE = /border-radius\s*:\s*([4-9]\d|\d{3,})px\b/i
export const EMOJI_ICON_RE = /<(?:span|i|div)\b[^>]*class=["'][^"']*icon[^"']*["'][^>]*>\s*[\u{1F300}-\u{1FAFF}]/u

export const COPY_OOPS_RE = />\s*Oops!\s*(?:Something went wrong)?/i
export const COPY_LIVE_CLOCK_RE = /\bLIVE\s+09:41\b/
export const COPY_BENEFIT_RE = /\b(?:supercharge\s+your\s+workflow|unlock\s+the\s+power\s+of|revolutionize\s+your|seamless\s+experience|elevate\s+your\s+(?:productivity|workflow|experience))\b/i
export const COPY_FAKE_STAT_RE = /\b(?:99\.9%|10x\s+(?:faster|better)|10,000\+\s+(?:users|teams|customers))\b/i

export const SCRIPT_STYLE_BLOCK_RE = /<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>/gi
export const COPY_TEXT_RE = />([^<>]+)</g
export const CTA_ELEMENT_RE = /<(?:a|button)\b[^>]*>([\s\S]{0,240}?)<\/(?:a|button)>/gi
export const HTML_TAG_STRIP_RE = /<[^>]+>/g
export const VAGUE_CTA_WORDS = new Set([
  "learn more",
  "read more",
  "see more",
  "get started",
  "click here",
  "try now",
  "start now",
  "подробнее",
  "узнать больше",
  "читать далее",
  "нажмите сюда",
  "приступить",
])
export const STOCK_IMAGE_RE = /\b((?:images\.unsplash\.com|source\.unsplash\.com|images\.pexels\.com|cdn\.pixabay\.com|unsplash\.com\/photos|(?:www\.)?pexels\.com\/(?:photo|video)|(?:www\.)?pixabay\.com\/(?:photos|images)))(?:[/?#]|\s|["')>]|$)/i
export const HEADING_ELEMENT_RE = /<h[1-6]\b[^>]*>([\s\S]{0,240}?)<\/h[1-6]>/gi
export const HEADING_EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u
export const FILLER_COPY_RE = /(?:\b(?:just|simply|easily)\s+(?:click|tap|press|add|enter|paste|install|run|drop|drag|configure|set up|integrate|connect|upload|choose|select|sign up)\b|\b(?:amazing|seamless(?:ly)?|effortless(?:ly)?|magical(?:ly)?)\b|(?:^|\s)(?:просто|легко)\s+(?:нажмите|кликните|введите|добавьте|установите|запустите|подключите|выберите)(?:\s|$|[,.!?])|(?:^|\s)(?:потрясающ[а-яё]*|бесшовн[а-яё]*|волшебн[а-яё]*)(?:\s|$|[,.!?]))/u
export const TESTIMONIAL_TEMPLATE_RE = /(?:\b(?:this product changed my life|this tool changed my life|it's a game changer|it is a game changer|best tool i've ever used|best tool i have ever used|i can't imagine working without it)\b|(?:^|\s)(?:этот продукт изменил мою жизнь|этот инструмент изменил мою жизнь|лучший инструмент, который я использовал|не могу представить работу без него)(?:\s|$|[,.!?]))/u

export const PROP_BOOL_NAME_RE = /\b(?:is|has|show|hide|can|with|no|enable|disable)[A-Z][A-Za-z0-9]*/g

export const TOKEN_VAR_REF_RE = /var\(\s*(--[A-Za-z0-9_-]+)\s*\)/g
export const TOKEN_VAR_USE_RE = /var\(\s*--/g
export const TOKEN_HEX_RE = /#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b/gi
export const TOKEN_COLORFN_RE = /\b(?:rgba?|hsla?)\([^)\n]*\)/gi
export const TOKEN_PX_RE = /(-?\d+(?:\.\d+)?)(px|rem)\b/gi
export const TOKEN_CLASS_RE = /\bclass(?:Name)?\s*=\s*(?:"([^"\n]*)"|'([^'\n]*)'|`([^`\n]*)`|\{((?:[^{}]|\{[^{}]*\}){0,800})\})/g
export const TOKEN_QUOTED_RE = /"([^"\n]*)"|'([^'\n]*)'|`([^`\n]*)`/g
export const TOKEN_ARBITRARY_RE = /^([A-Za-z][A-Za-z0-9-]*)-\[([^\]\n]{1,160})\]$/
export const TOKEN_ARB_DIM_RE = /^(-?\d+(?:\.\d+)?)(px|rem)$/
export const TOKEN_SCALE_PROP_RE = /^(?:padding(?:-[a-z]+)?|margin(?:-[a-z]+)?|gap|row-gap|column-gap|inset(?:-[a-z]+)?|top|right|bottom|left|border(?:-[a-z]+)*-radius)$/
export const TOKEN_DIM_PROP_RE = /^(?:padding(?:-[a-z]+)?|margin(?:-[a-z]+)?|gap|row-gap|column-gap|inset(?:-[a-z]+)?|top|right|bottom|left|width|height|min-width|min-height|max-width|max-height|font-size|line-height|letter-spacing|border(?:-[a-z]+)*-radius|border(?:-(?:top|right|bottom|left|block|inline|x|y|start|end))?(?:-width)?|outline(?:-width|-offset)?|scroll-margin(?:-[a-z]+)?|scroll-padding(?:-[a-z]+)?|text-indent|column-width|flex-basis|grid-template-columns|grid-template-rows|background-position|background-size)$/
export const TOKEN_SCALE_UTIL_RE = /^(?:p|px|py|pt|pb|pl|pr|ps|pe|m|mx|my|mt|mb|ml|mr|ms|me|gap|gap-x|gap-y|space-x|space-y|inset|inset-x|inset-y|top|right|bottom|left|start|end)$/
export const TOKEN_DIM_UTIL_RE = /^(?:p|px|py|pt|pb|pl|pr|ps|pe|m|mx|my|mt|mb|ml|mr|ms|me|gap|gap-x|gap-y|space-x|space-y|inset|inset-x|inset-y|top|right|bottom|left|start|end|w|h|min-w|min-h|max-w|max-h|size|basis|indent|border|border-[xy]|border-[trbl]|outline|text)$/
export const TOKEN_COLOR_UTIL_RE = /^(?:bg|text|border|border-[xytrbl]|from|via|to|ring|ring-offset|fill|stroke|caret|accent|divide|placeholder|decoration|outline|shadow|inset-ring)$/
export const TOKEN_RADIUS_UTIL_RE = /^rounded(?:-[a-z]{1,2})?$/
export const TOKEN_CSS_COMMENT_RE = /\/\*[\s\S]*?\*\//g
export const TOKEN_URL_STRIP_RE = /url\([^)]*\)|data:[^;\s)"']*|"[^"\n]*"|'[^'\n]*'/gi
export const TOKEN_JS_COMMENT_RE = /(?:^|[^:"'`\w])\/\//
export const TOKEN_CAMEL_PROP_RE = /([a-z0-9])([A-Z])/g
export const TOKEN_STYLE_ATTR_RE = /\bstyle\s*=\s*"([^"]*)"|\bstyle\s*=\s*'([^']*)'/g
export const TOKEN_STYLE_OBJ_RE = /\bstyle\s*=\s*\{\{([\s\S]*?)\}\}/g
export const TOKEN_STYLE_PAIR_RE = /([A-Za-z_$][\w$]*)\s*:\s*(?:"([^"\n]*)"|'([^'\n]*)'|`([^`\n]*)`|(-?\d+(?:\.\d+)?))/g


export const NONINTERACTIVE_TAGS = new Set(["div", "span", "p", "li", "img"])
export const INTERACTIVE_ROLES = new Set(["button", "link", "switch", "checkbox", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "radio", "tab", "treeitem", "combobox", "listbox", "slider", "spinbutton", "scrollbar", "gridcell"])
export const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"])
export const CLICK_ATTR_RE = /(?:^|\s)(?:onClick|onclick|@click|v-on:click|on:click)\s*=/i
export const KEYBOARD_ATTR_RE = /(?:^|\s)(?:onKeyDown|onKeyUp|onKeyPress|onkeydown|onkeyup|onkeypress|@keydown|@keyup|@keypress|v-on:key(?:down|up|press)|on:key(?:down|up|press))\s*=/i
export const ROLE_ATTR_RE = /(?:^|\s)role\s*=\s*(?:["']([^"']+)["']|\{\s*["']([^"']+)["']\s*\})/i
export const TABINDEX_ATTR_RE = /(?:^|\s)tabindex\s*=/i
export const AUTOFOCUS_RE = /(?:^|\s)autofocus(?:\s*=|\s|$)/i
export const PASTE_HANDLER_RE = /(?:^|\s)(?:onPaste|onpaste|@paste|v-on:paste|on:paste)\s*=\s*("[^"]*"|'[^']*'|\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\})/i
export const FORM_TAG_RE = /<form\b/i
export const FORM_INPUT_TYPE_RE = /(?:^|\s)type\s*=\s*(?:["']([^"']+)["']|\{\s*["']([^"']+)["']\s*\})/i
export const INPUT_NAME_ATTR_RE = /(?:^|\s)name\s*=/
export const INPUT_HINT_RE = /\b(?:email|e-mail|mail|phone|tel|telephone|url|website|number|qty|quantity|zip|postal)\b/i
export const IMAGE_TAG_RE = /<(img|Image)\b([^>]*)>/g
export const IMAGE_WIDTH_RE = /(?:^|\s)width\s*=/
export const IMAGE_HEIGHT_RE = /(?:^|\s)height\s*=/
export const IMAGE_FILL_RE = /(?:^|\s)fill(?:\s*=|\s|$)/
export const IMAGE_CLASS_SIZED_RE = /\b(?:w|h|size|aspect|object)-(?:\[?[\w.%/-]+\]?)|\b(?:w|h|size)-full\b|\baspect-(?:video|square)\b/
export const TAG_OPEN_RE = /<\s*(\/?)\s*([A-Za-z][A-Za-z0-9.:-]*)((?:\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}|"[^"]*"|'[^']*'|[^<>])*)>/g
export const CLASS_ATTR_RE = /\bclass(?:Name)?\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*["'`]([^"'`]*)["'`]\s*\})/i
export const CARD_EXCEPTION_RE = /(?:^|\s|-)(?:badge|chip|tag|pill|icon|avatar|logo)(?:\s|-|$)/i
export const SECTION_NUMBER_COPY_RE = /^(?:0[1-9]|1[0-2])(?:\s*[./)—–-]\s*|\s+[A-ZА-ЯЁ]|$)/
export const MOTION_LONG_RE = /(?:\b(?:transition|animation)(?:-duration)?\s*:[^;}\n]*(?:\b[5-9]\d{2,}ms\b|\b(?:0\.[5-9]|[1-9]\d*(?:\.\d+)?)s\b)|\b(?:duration|animate)-(?:[5-9]\d{2}|1000)\b|\bduration-\[(?:[5-9]\d{2}|\d{4,})ms\]|\btransition\s*=\s*\{[^\n]{0,160}?\bduration\s*:\s*(?:0\.[5-9]|[1-9]\d*(?:\.\d+)?)\b)/i
export const MOTION_EXEMPT_RE = /(?:@keyframes|skeleton|shimmer|pulse|spin|marquee|carousel|progress|loader|loading|transition-delay|animation-delay)/i
export const EASE_IN_RE = /\bease-in\b/i
export const EASE_IN_OUT_RE = /\bease-in-out\b/i
export const MOTION_SIGNAL_RE = /@keyframes\b|\btransition(?:-property|-duration)?\s*:|\banimation(?:-duration|-name)?\s*:|\banimate-[a-z]|\b(?:whileHover|whileTap|useReducedMotion|motion\.)/i
export const REDUCED_MOTION_RE = /prefers-reduced-motion|motion-safe:|motion-reduce:|useReducedMotion|reducedMotion/i
