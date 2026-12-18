import { parseAllowTokens as parseAllowTokensShared } from "../shared/allow.mjs"
import { collectMatchingFiles, toRel } from "../../runtime/paths.mjs"
import { CLI_SKIPPED_SEGMENTS } from "../../profiles.mjs"
import { readScannable } from "../../runtime/diskio.mjs"
import { isGeneratedFile } from "../../generated.mjs"
import { contrastRatio, parseColor } from "./wcag.mjs"
import { buildProjectFixHint, extractCssVarsFromText, loadProjectDesignContext } from "./tokens.mjs"
import { extractDeclaredRoutes, extractInternalHrefs, makeRouteIndex, routableHref } from "./routes.mjs"
import { resolveTailwindColorClass, tailwindFontSizePx, tailwindFontWeight } from "./tailwind-colors.mjs"
export { INTERNAL_HREF_RE, ROUTE_DECL_RE } from "./routes.mjs"

import { UI_EXT_RE, ALLOW_DIRECTIVE_RE, REFLEX_OVERRIDE_RE, PLACEHOLDER_RE, PLACEHOLDER_NAME_RE, TODO_WORD_RE, TODO_LINE_COMMENT_RE, TODO_TEXT_RE, LINE_TODO_RE, HTML_DOC_RE, HTML_TAG_FULL_RE, META_TAG_RE, META_NAME_ATTR_RE, META_CONTENT_ATTR_RE, VP_USER_SCALABLE_RE, VP_MAX_SCALE_RE, DEAD_LINK_RE, HREF_VALUE_RE, INPUT_TAG_RE, INPUT_PLACEHOLDER_RE, INPUT_NAME_RE, INPUT_ID_RE, INPUT_TYPE_HIDDEN_RE, LABEL_TAG_RE, LABEL_FOR_RE, MOTION_ALL_RE, MOTION_LAYOUT_RE, GRADIENT_TEXT_RE, PURPLE_WASH_RE, CARD_STRIPE_RE, BOUNCE_BEZIER_RE, NEON_GLOW_RE, BIG_RADIUS_RE, EMOJI_ICON_RE, COPY_OOPS_RE, COPY_LIVE_CLOCK_RE, COPY_BENEFIT_RE, COPY_FAKE_STAT_RE, SCRIPT_STYLE_BLOCK_RE, COPY_TEXT_RE, CTA_ELEMENT_RE, HTML_TAG_STRIP_RE, VAGUE_CTA_WORDS, STOCK_IMAGE_RE, HEADING_ELEMENT_RE, HEADING_EMOJI_RE, FILLER_COPY_RE, TESTIMONIAL_TEMPLATE_RE, PROP_BOOL_NAME_RE, TOKEN_VAR_REF_RE, TOKEN_VAR_USE_RE, TOKEN_HEX_RE, TOKEN_COLORFN_RE, TOKEN_PX_RE, TOKEN_CLASS_RE, TOKEN_QUOTED_RE, TOKEN_ARBITRARY_RE, TOKEN_ARB_DIM_RE, TOKEN_SCALE_PROP_RE, TOKEN_DIM_PROP_RE, TOKEN_SCALE_UTIL_RE, TOKEN_DIM_UTIL_RE, TOKEN_COLOR_UTIL_RE, TOKEN_RADIUS_UTIL_RE, TOKEN_CSS_COMMENT_RE, TOKEN_URL_STRIP_RE, TOKEN_JS_COMMENT_RE, TOKEN_CAMEL_PROP_RE, TOKEN_STYLE_ATTR_RE, TOKEN_STYLE_OBJ_RE, TOKEN_STYLE_PAIR_RE, NONINTERACTIVE_TAGS, INTERACTIVE_ROLES, VOID_TAGS, CLICK_ATTR_RE, KEYBOARD_ATTR_RE, ROLE_ATTR_RE, TABINDEX_ATTR_RE, AUTOFOCUS_RE, PASTE_HANDLER_RE, FORM_TAG_RE, FORM_INPUT_TYPE_RE, INPUT_NAME_ATTR_RE, INPUT_HINT_RE, IMAGE_TAG_RE, IMAGE_WIDTH_RE, IMAGE_HEIGHT_RE, IMAGE_FILL_RE, IMAGE_CLASS_SIZED_RE, TAG_OPEN_RE, CLASS_ATTR_RE, CARD_EXCEPTION_RE, SECTION_NUMBER_COPY_RE, MOTION_LONG_RE, MOTION_EXEMPT_RE, EASE_IN_RE, EASE_IN_OUT_RE, MOTION_SIGNAL_RE, REDUCED_MOTION_RE } from "./patterns.mjs"
export * from "./patterns.mjs"

import { line_at_offset, firstColorToken, parsePx, asStringMap, blankCssComments, uiColorLiterals, iterDecls, countNewlines, lineStartOffset, jsCommentBefore, stripClassVariants, baseTailwindClass, tailwindClassTokens, singleTailwindColor, tailwindTokensFromValue, tailwindGradientBackground, tailwindBackground, checkTailwindContrastInClasses, classHasLeaf, tokenDriftCtx, camelToKebab, parseCssBlocks, parseDeclarations, checkContrastBlock, blankMarkupComments, blankScriptStyleBlocks, blankJsStringContents, isStringBlankedAt, matchAllOutsideBlanked, execOutsideBlanked, normalizeVisibleCopy, visibleCopySegments, trimCtaNoise, normalizeCtaText, iterElements, classAttrValue, classTokens, hasSpread, roleAttrValue, inputTypeValue, isCardish, isEyebrow, isIconTile, isItalicSerif, isNegativeDisplayTracking, isOversizedHeadingClass, line_index_at } from "./analysis-utils.mjs"

export function isUiFile(rel) {
  return UI_EXT_RE.test(String(rel).replaceAll("\\", "/"))
}

export function collectUiFiles(paths, root, excludePaths = []) {
  return collectMatchingFiles(paths, root, isUiFile, excludePaths, CLI_SKIPPED_SEGMENTS)
}

export const ROUTE_SOURCE_EXT_RE = /\.(?:html?|jsx?|tsx?|mdx?|vue|svelte|astro)$/i
export const ROUTE_DECLARATION_EXT_RE = /\.(?:[cm]?[jt]sx?)$/i

export function isUiRouteSourceFile(rel) {
  return ROUTE_SOURCE_EXT_RE.test(String(rel).replaceAll("\\", "/"))
}

export function collectUiRouteSourceFiles(paths, root, excludePaths = []) {
  return collectMatchingFiles(paths, root, isUiRouteSourceFile, excludePaths, CLI_SKIPPED_SEGMENTS)
}

export function buildUiRouteIndex(root, files) {
  const index = makeRouteIndex()
  let frameworkFiles = 0
  let staticHtmlFiles = 0
  let staticEntryFiles = 0
  let declaredRoutes = 0
  for (const file of files) {
    const rel = toRel(root, file)
    const kind = index.addFile(rel)
    if (kind === "framework") frameworkFiles++
    else if (kind === "static-html") {
      staticHtmlFiles++
      if (/(?:^|\/)index\.html?$/i.test(rel) || /^(?:public|dist|build|out)\//i.test(rel)) staticEntryFiles++
    }
    if (!ROUTE_DECLARATION_EXT_RE.test(rel)) continue
    const text = readScannable(file)
    if (text === null) continue
    const declared = extractDeclaredRoutes(text)
    declaredRoutes += declared.length
    for (const route of declared) index.addDeclared(route)
  }
  return {
    index,
    reliable: frameworkFiles > 0 || declaredRoutes > 0 || staticEntryFiles > 0 || staticHtmlFiles >= 2,
    frameworkFiles,
    staticHtmlFiles,
    staticEntryFiles,
    declaredRoutes,
  }
}

function parseAllowTokens(line) {
  return parseAllowTokensShared(line, ALLOW_DIRECTIVE_RE)
}

const REFLEX_RULE_IDS = new Set(["ui/ai-visual-tells", "ui/ai-layout-tells", "ui/copy-slop", "ui/boolean-prop-hell"])

function collectReflexOverrides(lines) {
  const overridden = new Set()
  const limit = Math.min(lines.length, 20)
  for (let i = 0; i < limit; i++) {
    const m = REFLEX_OVERRIDE_RE.exec(lines[i] ?? "")
    if (m !== null && m[2].trim().length >= 3) {
      for (const id of m[1].trim().split(/[\s,]+/)) {
        if (REFLEX_RULE_IDS.has(id)) overridden.add(id)
      }
    }
    if (/stop-ai-slop-ignore-file/i.test(lines[i] ?? "")) {
      const toks = parseAllowTokens(lines[i])
      if (toks) for (const t of toks) overridden.add(t)
    }
  }
  return overridden
}

function isLineAllowed(lines, idx, ruleId, fileOverrides) {
  if (fileOverrides.has("*") || fileOverrides.has(ruleId)) return true
  const cur = parseAllowTokens(lines[idx])
  if (cur !== null && (cur.has("*") || cur.has(ruleId))) return true
  if (idx > 0) {
    const prev = lines[idx - 1] ?? ""
    if (/(?:ignore-next-line|slop-allow)/i.test(prev)) {
      const pt = parseAllowTokens(prev)
      if (pt !== null && (pt.has("*") || pt.has(ruleId))) return true
    }
  }
  return false
}

export function checkUiFile(rel, text, opts = {}) {
  const normRel = String(rel).replaceAll("\\", "/")
  const lines = text.replaceAll("\r\n", "\n").split("\n")
  const projectCtx = opts.projectCtx ?? null
  const fileOverrides = collectReflexOverrides(lines)
  const localVars = new Map(projectCtx?.cssVars ?? [])
  extractCssVarsFromText(text, localVars)
  const hasFocusVisible = /:focus-visible\b|focus-visible:/.test(text)
  const isCssLike = /\.(?:css|scss)$/i.test(normRel)
  const isMarkupLike = /\.(?:html|htm|jsx|tsx|vue|svelte|astro)$/i.test(normRel)
  const findings = []

  const push = (rule, severity, lineIdx, reason, fixHint = null) => {
    const idx = Math.max(0, Math.min(lines.length - 1, lineIdx))
    if (isLineAllowed(lines, idx, rule, fileOverrides)) return
    const f = { rel: normRel, rule, severity, lineNo: idx + 1, lines: [lines[idx] ?? ""], reason }
    if (fixHint) f.fixHint = fixHint
    findings.push(f)
  }

  // CSS blocks: WCAG contrast, tiny body font, tiny interactive touch target, outline:none
  const cssSegments = []
  if (isCssLike) {
    cssSegments.push({ offsetLine: 0, css: text })
  } else if (isMarkupLike) {
    for (const m of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
      const offsetLine = text.slice(0, m.index).split("\n").length - 1
      cssSegments.push({ offsetLine, css: m[1] })
    }
  }
  const cssSelectorByLine = new Map()
  for (const seg of cssSegments) {
    for (const block of parseCssBlocks(seg.css)) {
      const firstLine = seg.offsetLine + block.lineNo - 1
      const lastLine = firstLine + countNewlines(block.body) + 1
      for (let line = firstLine; line <= lastLine; line++) cssSelectorByLine.set(line, block.selector)
      if (block.selector.startsWith("@")) continue
      const props = parseDeclarations(block.body)
      const lineNo = seg.offsetLine + block.lineNo
      checkContrastBlock(props, lineNo, localVars, push, projectCtx)
      const displaySelector = /(?:^|[\s,.])(?:h1|h2|h3|\.hero|\.display|\.headline)(?:[\s,.:]|$)/i.test(block.selector)
      if (displaySelector) {
        const layoutFix = buildProjectFixHint("ui/ai-layout-tells", projectCtx, null)
        const layoutAllow = projectCtx?.allowTokens ?? new Set()
        const fs = parsePx(props.get("font-size"))
        const ls = /^(-?\d+(?:\.\d+)?)(px|em|rem)$/i.exec(String(props.get("letter-spacing") ?? "").trim())
        if (ls !== null) {
          const n = Number(ls[1])
          const unit = ls[2].toLowerCase()
          if (((unit === "px" && n <= -0.5) || (unit !== "px" && n <= -0.02)) && !layoutAllow.has("negative-tracking")) {
            push("ui/ai-layout-tells", "warning", lineNo - 1, "extreme negative tracking on display-sized text", layoutFix)
          }
        }
        if (!layoutAllow.has("serif-accent") && /italic/i.test(props.get("font-style") ?? "") && /(?:serif|georgia|playfair|times)/i.test(props.get("font-family") ?? "")) {
          push("ui/ai-layout-tells", "warning", lineNo - 1, "italic serif accent typography cliché", layoutFix)
        }
        if (!layoutAllow.has("oversized-h1") && /(?:^|[\s,.])(?:h1|\.hero|\.display)(?:[\s,.:]|$)/i.test(block.selector) && fs !== null && fs >= 88) {
          push("ui/ai-layout-tells", "warning", lineNo - 1, "oversized display H1 typography", layoutFix)
        }
      }
      if (/(?:^|[\s,])(?:html|body|:root)(?:[\s,]|$)/i.test(block.selector)) {
        const fs = parsePx(props.get("font-size"))
        if (fs !== null && fs < 11) {
          push("ui/a11y-basics", "error", lineNo - 1, `root/body font-size ${fs}px < 11px`)
        }
      }
      if (/(?:^|[\s,])(?:button|a|\.btn|\[role=["']?button["']?\])(?:[\s,.:]|$)/i.test(block.selector)) {
        const w = parsePx(props.get("width"))
        const h = parsePx(props.get("height"))
        const minW = parsePx(props.get("min-width")) ?? 0
        const minH = parsePx(props.get("min-height")) ?? 0
        if (w !== null && h !== null && w < 44 && h < 44 && minW < 44 && minH < 44) {
          push("ui/a11y-basics", "error", lineNo - 1, `interactive target ${w}x${h}px < 44px (${block.selector})`)
        }
      }
    }
  }

  let fakeStatHits = 0
  let firstFakeStatLine = -1
  const visibleLines = isMarkupLike ? blankMarkupComments(lines) : lines
  const tasteScanText = isMarkupLike ? blankScriptStyleBlocks(visibleLines.join("\n")) : ""
  const tagScanText = isMarkupLike && /\.(?:jsx|tsx)$/i.test(normRel) ? blankJsStringContents(tasteScanText) : tasteScanText
  const structureScanText = isMarkupLike ? tasteScanText : ""
  const copySegments = isMarkupLike ? visibleCopySegments(tasteScanText) : []
  const stockScanLines = isCssLike ? blankCssComments(text).split("\n") : visibleLines

  if (isMarkupLike) {
    for (const m of tasteScanText.matchAll(CTA_ELEMENT_RE)) {
      const ctaText = normalizeCtaText(m[1] ?? "")
      if (VAGUE_CTA_WORDS.has(ctaText)) {
        push("ui/vague-cta", "advisory", line_at_offset(tasteScanText, m.index), `bare CTA text "${ctaText}"`)
      }
    }
    for (const m of tasteScanText.matchAll(HEADING_ELEMENT_RE)) {
      if (HEADING_EMOJI_RE.test(m[1] ?? "")) {
        push("ui/emoji-heading", "advisory", line_at_offset(tasteScanText, m.index), "emoji inside heading text")
      }
    }
    const exclamationLines = []
    for (const seg of copySegments) {
      if (seg.copy.includes("!") || seg.copy.includes("！")) exclamationLines.push(seg.line)
      if (FILLER_COPY_RE.test(seg.lower)) {
        push("ui/filler-words", "advisory", seg.line, "marketing filler wording in visible copy")
      }
      if (TESTIMONIAL_TEMPLATE_RE.test(seg.lower)) {
        push("ui/testimonial-template", "advisory", seg.line, "canned testimonial praise template")
      }
      if (SECTION_NUMBER_COPY_RE.test(seg.copy) && seg.copy.length < 80 && !(projectCtx?.allowTokens ?? new Set()).has("numbered-section")) {
        push("ui/ai-layout-tells", "warning", seg.line, "numbered section label copy pattern", buildProjectFixHint("ui/ai-layout-tells", projectCtx, null))
      }
    }
    if (exclamationLines.length >= 2) {
      push("ui/exclamation-density", "advisory", exclamationLines[0], `${exclamationLines.length} exclamation-marked copy fragments`)
    }
  }

  if (isMarkupLike) {
    for (const m of matchAllOutsideBlanked(structureScanText, tagScanText, /<img\b([^>]*)>/gi)) {
      const attrs = m[1]
      if (!/\balt\s*=/.test(attrs) && !/\{\s*\.\.\./.test(attrs) && !/\baria-hidden\s*=\s*["']true["']/i.test(attrs)) {
        const idx = line_at_offset(structureScanText, m.index)
        push("ui/a11y-basics", "error", idx, "<img> missing alt attribute")
      }
    }

    const htmlDoc = execOutsideBlanked(structureScanText, tagScanText, HTML_DOC_RE)
    if (htmlDoc !== null) {
      let viewportSeen = false
      for (const m of matchAllOutsideBlanked(structureScanText, tagScanText, META_TAG_RE)) {
        const nm = META_NAME_ATTR_RE.exec(m[0])
        if (nm === null || nm[1].toLowerCase() !== "viewport") continue
        viewportSeen = true
        const cm = META_CONTENT_ATTR_RE.exec(m[0])
        const content = cm === null ? "" : (cm[1] ?? cm[2] ?? cm[3] ?? "")
        const idx = line_at_offset(structureScanText, m.index)
        if (VP_USER_SCALABLE_RE.test(content)) {
          push("ui/viewport-meta", "error", idx, "viewport meta disables pinch zoom (user-scalable=no)")
        } else {
          const ms = VP_MAX_SCALE_RE.exec(content)
          if (ms !== null && Number(ms[1]) <= 1) {
            push("ui/viewport-meta", "error", idx, `viewport meta caps zoom at maximum-scale=${ms[1]}`)
          }
        }
      }
      if (!viewportSeen) {
        const idx = line_at_offset(structureScanText, htmlDoc.index)
        push("ui/viewport-meta", "error", idx, 'full HTML document missing <meta name="viewport">')
      }
    }

    for (const m of matchAllOutsideBlanked(structureScanText, tagScanText, DEAD_LINK_RE)) {
      const hm = HREF_VALUE_RE.exec(m[0])
      const idx = line_at_offset(structureScanText, m.index)
      push("ui/dead-link", "warning", idx, `dead link href="${(hm?.[1] ?? "").trim().slice(0, 60)}"`)
    }

    const routeIndex = opts.routeIndex ?? null
    if (routeIndex !== null && routeIndex.size() > 0) {
      const missing = new Set()
      for (const link of extractInternalHrefs(structureScanText)) {
        if (isStringBlankedAt(structureScanText, tagScanText, link.index)) continue
        const path = routableHref(link.href)
        if (path === null || routeIndex.has(path) || missing.has(path)) continue
        missing.add(path)
        const idx = line_at_offset(structureScanText, link.index)
        push("ui/dead-link", "warning", idx, `internal href "${link.href.slice(0, 60)}" has no matching route in the scanned project`)
      }
    }

    const labelFor = new Set()
    for (const lm of matchAllOutsideBlanked(structureScanText, tagScanText, LABEL_TAG_RE)) {
      const fm = LABEL_FOR_RE.exec(lm[0])
      if (fm !== null) {
        const v = fm[1] ?? fm[2]
        if (v !== undefined) labelFor.add(v)
      }
    }
    for (const m of matchAllOutsideBlanked(structureScanText, tagScanText, INPUT_TAG_RE)) {
      const tag = m[0]
      if (!INPUT_PLACEHOLDER_RE.test(tag) || INPUT_TYPE_HIDDEN_RE.test(tag) || INPUT_NAME_RE.test(tag)) continue
      const idm = INPUT_ID_RE.exec(tag)
      const inputId = idm === null ? null : (idm[1] ?? idm[2])
      if (inputId !== null && labelFor.has(inputId)) continue
      const before = structureScanText.slice(0, m.index).toLowerCase()
      if (before.lastIndexOf("<label") > before.lastIndexOf("</label")) continue
      const idx = line_at_offset(structureScanText, m.index)
      push("ui/placeholder-as-label", "error", idx, "<input> relies on placeholder as its only label")
    }

    for (const m of matchAllOutsideBlanked(structureScanText, tagScanText, HTML_TAG_FULL_RE)) {
      if (!/\blang\s*=/.test(m[1])) {
        push("ui/a11y-basics", "error", line_at_offset(structureScanText, m.index), "<html> missing lang attribute")
      }
    }
  }

    const elements = iterElements(structureScanText, tagScanText)
    const layoutFix = buildProjectFixHint("ui/ai-layout-tells", projectCtx, null)
    const layoutAllow = projectCtx?.allowTokens ?? new Set()
    const cardStack = []
    const interactiveStack = []
    const backgroundStack = []
    const interactiveComponentTags = new Set(["Link", "NavLink", "NuxtLink", "RouterLink", "router-link"])
    let formDepth = 0
    let nestedCardHits = 0
    for (const el of elements) {
      if (el.closing) {
        if (el.tag === "form" && formDepth > 0) formDepth--
        for (let pos = cardStack.length - 1; pos >= 0; pos--) {
          if (cardStack[pos].tag === el.tag) {
            cardStack.length = pos
            break
          }
        }
        for (let pos = interactiveStack.length - 1; pos >= 0; pos--) {
          if (interactiveStack[pos].tag === el.tag) {
            interactiveStack.length = pos
            break
          }
        }
        for (let pos = backgroundStack.length - 1; pos >= 0; pos--) {
          if (backgroundStack[pos].tag === el.tag) {
            backgroundStack.length = pos
            break
          }
        }
        continue
      }

      const idx = line_index_at(structureScanText, el.index)
      const attrs = el.attrs
      const cls = classAttrValue(attrs)
      const role = roleAttrValue(attrs).toLowerCase()
      const componentInteractive = interactiveComponentTags.has(el.rawTag)
      const nativeInteractive = el.tag === "a" || el.tag === "button"
      const roleInteractive = INTERACTIVE_ROLES.has(role)
      const semanticallyInteractive = nativeInteractive || componentInteractive || roleInteractive
      const hasKeyboard = KEYBOARD_ATTR_RE.test(attrs)
      const hasClick = CLICK_ATTR_RE.test(attrs)
      const ariaHidden = /\baria-hidden\s*=\s*["']true["']/i.test(attrs)
      if (!layoutAllow.has("nested-card") && isCardish(attrs) && cardStack.length > 0 && nestedCardHits < 3) {
        nestedCardHits++
        push("ui/ai-layout-tells", "warning", idx, "card-in-card visual scaffolding", layoutFix)
      }
      if (semanticallyInteractive && interactiveStack.length > 0) {
        push("ui/nested-interactive", "error", idx, `${el.rawTag} nested inside ${interactiveStack[interactiveStack.length - 1].tag}`)
      }
      if (!layoutAllow.has("eyebrow") && !layoutAllow.has("kicker") && isEyebrow(attrs) && !/\b(?:nav|breadcrumb)\b/i.test(cls) && /<h[12]\b/i.test(structureScanText.slice(el.end, el.end + 600))) {
        push("ui/ai-layout-tells", "warning", idx, "uppercase eyebrow/kicker label above heading", layoutFix)
      }
      if (!layoutAllow.has("icon-tile") && isIconTile(attrs, structureScanText.slice(el.end, el.end + 240))) {
        push("ui/ai-layout-tells", "warning", idx, "icon centered in tinted rounded tile", layoutFix)
      }
      if (!layoutAllow.has("serif-accent") && isItalicSerif(attrs) && !/^(?:blockquote|q|cite)$/.test(el.tag) && !/\bprose\b/.test(cls)) {
        push("ui/ai-layout-tells", "warning", idx, "italic serif accent typography cliché", layoutFix)
      }
      if (!layoutAllow.has("negative-tracking") && isNegativeDisplayTracking(attrs)) {
        push("ui/ai-layout-tells", "warning", idx, "extreme negative tracking on display-sized text", layoutFix)
      }
      if (!layoutAllow.has("oversized-h1") && el.tag === "h1" && isOversizedHeadingClass(attrs)) {
        push("ui/ai-layout-tells", "warning", idx, "oversized display H1 typography", layoutFix)
      }

      if (hasClick && !ariaHidden && !hasSpread(attrs)) {
        if (NONINTERACTIVE_TAGS.has(el.tag)) {
          if (roleInteractive) {
            if (!hasKeyboard) push("ui/missing-keyboard-handler", "error", idx, `role="${role}" click target has no keyboard handler`)
          } else {
            const customRoleWithKeyboard = role !== "" && role !== "presentation" && role !== "none" && hasKeyboard
            if (!customRoleWithKeyboard) {
              push("ui/noninteractive-click", "error", idx, `<${el.tag}> uses click handler without interactive semantics`)
            }
          }
        }
        const linkWithoutTarget = (el.tag === "a" || componentInteractive) && !/(?:^|\s)(?:href|to)\s*=/i.test(attrs)
        if (linkWithoutTarget && !hasKeyboard && !TABINDEX_ATTR_RE.test(attrs)) {
          push("ui/noninteractive-click", "error", idx, `<${el.rawTag}> uses click handler without href/to or keyboard semantics`)
        }
        if (roleInteractive && !NONINTERACTIVE_TAGS.has(el.tag) && !hasKeyboard) {
          push("ui/missing-keyboard-handler", "error", idx, `role="${role}" click target has no keyboard handler`)
        }
      }
      const pasteMatch = PASTE_HANDLER_RE.exec(attrs)
      if (pasteMatch !== null && /\bpreventDefault\s*\(/.test(pasteMatch[1])) {
        push("ui/paste-blocked", "error", idx, "paste handler calls preventDefault and blocks user paste")
      }
      if (AUTOFOCUS_RE.test(attrs) && !/(?:^|\s)autofocus\s*=\s*(?:\{\s*)?["']?false\b/i.test(attrs)) {
        push("ui/autofocus-steal", "advisory", idx, "autofocus moves focus without a user gesture")
      }
      if ((el.tag === "img" || el.rawTag === "Image") && !hasSpread(attrs)) {
        const sized = IMAGE_WIDTH_RE.test(attrs) && IMAGE_HEIGHT_RE.test(attrs)
        const fill = IMAGE_FILL_RE.test(attrs)
        const classSized = IMAGE_CLASS_SIZED_RE.test(cls)
        if (!sized && !fill && !classSized) {
          push("ui/img-no-dimensions", "warning", idx, `<${el.rawTag}> has no intrinsic dimensions or sizing contract`)
        }
      }
      if (el.tag === "input" && !hasSpread(attrs)) {
        const type = inputTypeValue(attrs)
        const passive = ["hidden", "submit", "button", "reset", "image"].includes(type)
        if (formDepth > 0 && !passive && !INPUT_NAME_ATTR_RE.test(attrs)) {
          push("ui/input-no-name", "advisory", idx, "form input has no name attribute and will not serialize")
        }
        const identity = attrs.toLowerCase()
        if (!passive && (type === "" || type === "text")) {
          if (/\b(?:email|e-mail)\b/.test(identity)) {
            push("ui/form-contract", "warning", idx, "email-shaped input uses text type instead of type=email")
          } else if (/\b(?:phone|tel|telephone)\b/.test(identity)) {
            push("ui/form-contract", "warning", idx, "phone-shaped input uses text type instead of type=tel")
          } else if (/\b(?:url|website)\b/.test(identity)) {
            push("ui/form-contract", "warning", idx, "url-shaped input uses text type instead of type=url")
          }
        }
        if (/\b(?:number|qty|quantity|zip|postal)\b/.test(identity) && !/(?:^|\s)inputmode\s*=/i.test(attrs) && !/(?:^|\s)type\s*=\s*["']number["']/i.test(attrs)) {
          push("ui/form-contract", "warning", idx, "numeric-shaped input has no inputmode contract")
        }
      }

      const twTokens = tailwindTokensFromValue(cls)
      if (twTokens.length > 0) {
        const fg = singleTailwindColor(twTokens, "text", projectCtx, localVars)
        const ownBg = tailwindBackground(twTokens, projectCtx, localVars)
        const inheritedBg = backgroundStack.length > 0 ? backgroundStack[backgroundStack.length - 1].bg : null
        const effectiveBg = ownBg ?? inheritedBg
        if (fg !== null && effectiveBg !== null && (effectiveBg.color.a ?? 1) >= 1) {
          const ratio = contrastRatio(fg.color, effectiveBg.color)
          const fontSize = tailwindFontSizePx(twTokens)
          const fontWeight = tailwindFontWeight(twTokens)
          const threshold = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700) ? 3.0 : 4.5
          if (ratio !== null && ratio < threshold) {
            const fixHint = buildProjectFixHint("ui/wcag-contrast", projectCtx, null)
            push("ui/wcag-contrast", "error", idx, `tailwind contrast ${ratio.toFixed(2)}:1 < ${threshold}:1 (${fg.cls} on ${effectiveBg.cls})`, fixHint)
          }
        }
      }

      if (el.tag === "form") formDepth++
      const nativeVoid = el.rawTag === el.rawTag.toLowerCase() && VOID_TAGS.has(el.tag) && !componentInteractive
      const isVoid = el.selfClosing || nativeVoid
      if (!isVoid) {
        if (isCardish(attrs)) cardStack.push({ tag: el.tag })
        if (semanticallyInteractive) interactiveStack.push({ tag: el.tag })
        if (twTokens.length > 0) {
          const ownBg = tailwindBackground(twTokens, projectCtx, localVars)
          if (ownBg !== null && (ownBg.color.a ?? 1) >= 1) backgroundStack.push({ tag: el.tag, bg: ownBg })
        }
      }
    }

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ""
    const vraw = visibleLines[i] ?? ""

    const stockLine = stockScanLines[i] ?? ""
    const stockHit = STOCK_IMAGE_RE.exec(stockLine)
    if (stockHit !== null && !TOKEN_JS_COMMENT_RE.test(stockLine.slice(0, stockHit.index))) {
      push("ui/generic-imagery", "advisory", i, `stock imagery CDN reference ${stockHit[1] ?? stockHit[0]}`)
    }

    if (PLACEHOLDER_RE.test(vraw)) {
      push("ui/placeholder-asset", "error", i, raw.trim().slice(0, 80))
    }

    if (MOTION_ALL_RE.test(raw)) {
      push("ui/motion-perf", "error", i, "avoid `all` in transition / will-change")
    } else if (MOTION_LAYOUT_RE.test(raw)) {
      push("ui/motion-perf", "error", i, "layout-thrashing property animated in transition")
    }

    if (!MOTION_EXEMPT_RE.test(raw) && MOTION_LONG_RE.test(raw)) {
      push("ui/motion-duration", "advisory", i, "UI motion duration reaches 500ms or more")
    }
    const exitMotionContext = /\b(?:leave|exit|fade-out|dismiss|closing)\b/i.test(raw) || /\b(?:leave|exit|fade-out|dismiss|closing)\b/i.test(cssSelectorByLine.get(i) ?? "")
    const easeInHit = EASE_IN_RE.test(raw) || /\bease\s*:\s*["']easeIn["']/.test(raw)
    const easeInOutHit = EASE_IN_OUT_RE.test(raw) || /\bease\s*:\s*["']easeInOut["']/.test(raw)
    const easeSignal = /\btransition\b|\btransition-property\b|\btransition\s*:|transition-|\bduration-|\banimate-|\bease\s*:/.test(raw)
    if (easeSignal && easeInHit && !easeInOutHit && !exitMotionContext) {
      push("ui/motion-ease", "advisory", i, "ease-in accelerates into the end state on a non-exit transition")
    }
    if (!hasFocusVisible && /\boutline\s*:\s*(?:none|0)\b/i.test(raw)) {
      push("ui/a11y-basics", "error", i, "outline removed without :focus-visible fallback")
    }

    if (isMarkupLike) {
      const inlineStyle = /\bstyle\s*=\s*"([^"]+)"/i.exec(raw)
      if (inlineStyle !== null) {
        const props = parseDeclarations(inlineStyle[1])
        checkContrastBlock(props, i + 1, localVars, push, projectCtx)
      }
      const jsxStyle = /color\s*:\s*["']([^"']+)["'][^}\n]*backgroundColor\s*:\s*["']([^"']+)["']|backgroundColor\s*:\s*["']([^"']+)["'][^}\n]*color\s*:\s*["']([^"']+)["']/i.exec(raw)
      if (jsxStyle !== null) {
        const fgRaw = jsxStyle[1] ?? jsxStyle[4]
        const bgRaw = jsxStyle[2] ?? jsxStyle[3]
        const props = new Map([
          ["color", fgRaw],
          ["background-color", bgRaw],
        ])
        checkContrastBlock(props, i + 1, localVars, push, projectCtx)
      }
    }

    // Reflex: AI visual tells (respecting DESIGN.md / uiAllowTokens waivers)
    const allow = projectCtx?.allowTokens ?? new Set()
    const tellFix = buildProjectFixHint("ui/ai-visual-tells", projectCtx, null)
    if (!allow.has("gradient-text") && GRADIENT_TEXT_RE.test(raw)) {
      push("ui/ai-visual-tells", "warning", i, "gradient text cliché", tellFix)
    } else if (!allow.has("purple") && !allow.has("indigo") && !allow.has("violet") && PURPLE_WASH_RE.test(raw)) {
      push("ui/ai-visual-tells", "warning", i, "purple/indigo default AI gradient wash", tellFix)
    } else if (CARD_STRIPE_RE.test(raw)) {
      push("ui/ai-visual-tells", "warning", i, "generic card border-left accent stripe", tellFix)
    } else if (!allow.has("bounce") && BOUNCE_BEZIER_RE.test(raw)) {
      push("ui/ai-visual-tells", "warning", i, "overshoot bounce cubic-bezier", tellFix)
    } else if (!allow.has("dark-glow") && NEON_GLOW_RE.test(raw)) {
      push("ui/ai-visual-tells", "warning", i, "heavy neon dark-glow box-shadow", tellFix)
    } else if (BIG_RADIUS_RE.test(raw) && !/(?:pill|badge|avatar|circle|chip|toggle|switch|rounded-full)/i.test(raw)) {
      push("ui/ai-visual-tells", "warning", i, "excessive border-radius >= 40px on container", tellFix)
    } else if (isMarkupLike && EMOJI_ICON_RE.test(raw)) {
      push("ui/ai-visual-tells", "warning", i, "raw emoji used inside icon container", tellFix)
    }

    // Reflex: Copy slop
    if (isMarkupLike) {
      if (COPY_OOPS_RE.test(vraw)) push("ui/copy-slop", "warning", i, "generic 'Oops!' error copy")
      else if (COPY_LIVE_CLOCK_RE.test(vraw)) push("ui/copy-slop", "warning", i, "fake 'LIVE 09:41' status badge")
      else if (COPY_BENEFIT_RE.test(vraw)) push("ui/copy-slop", "warning", i, "generic AI benefit-speak copy")
      if (COPY_FAKE_STAT_RE.test(vraw)) {
        fakeStatHits++
        if (firstFakeStatLine === -1) firstFakeStatLine = i
      }
      if (TODO_WORD_RE.test(vraw)) {
        const tm = TODO_TEXT_RE.exec(vraw)
        const lineTodo = LINE_TODO_RE.test(vraw)
        const textTodo = tm !== null && !TODO_LINE_COMMENT_RE.test(tm[0].slice(0, tm[0].search(TODO_WORD_RE)))
        if (textTodo || lineTodo) {
          push("ui/placeholder-asset", "warning", i, "visible TODO/FIXME left in rendered text")
        }
      }
      const nm = PLACEHOLDER_NAME_RE.exec(vraw)
      if (nm !== null && !TODO_LINE_COMMENT_RE.test(vraw.slice(0, nm.index))) {
        push("ui/placeholder-asset", "warning", i, "placeholder persona name (John/Jane Doe)")
      }
    }
  }

  if ((isCssLike || isMarkupLike) && !REDUCED_MOTION_RE.test(text)) {
    let motionSignals = 0
    let firstMotionLine = -1
    for (let i = 0; i < lines.length; i++) {
      if (MOTION_SIGNAL_RE.test(lines[i] ?? "") && !/(?:transition-delay|animation-delay)/i.test(lines[i] ?? "")) {
        motionSignals++
        if (firstMotionLine === -1) firstMotionLine = i
      }
    }
    if (motionSignals >= 2 && firstMotionLine !== -1) {
      push("ui/reduced-motion", "warning", firstMotionLine, `${motionSignals} motion signals without a prefers-reduced-motion alternative`)
    }
  }

  if (fakeStatHits >= 2 && firstFakeStatLine !== -1) {
    push("ui/copy-slop", "warning", firstFakeStatLine, `${fakeStatHits} cliché KPI/stat callouts (99.9% / 10x / 10,000+)`)
  }

  // Reflex: Boolean prop proliferation in JSX/TSX/Vue/Svelte components
  if (/\.(?:jsx|tsx|vue|svelte)$/i.test(normRel)) {
    const propsBlockRe = /(?:interface\s+\w*Props\b[^{]*\{|type\s+\w*Props\b[^=]*=\s*\{)([\s\S]{0,1500}?)\}/g
    for (const m of text.matchAll(propsBlockRe)) {
      const body = m[1]
      const boolTyped = [...body.matchAll(/(\w+)\??\s*:\s*boolean\b/g)].map((x) => x[1])
      const boolNamed = [...body.matchAll(PROP_BOOL_NAME_RE)].map((x) => x[0])
      const distinct = new Set([...boolTyped, ...boolNamed])
      if (distinct.size >= 5) {
        const lineIdx = text.slice(0, m.index).split("\n").length - 1
        push("ui/boolean-prop-hell", "warning", lineIdx, `${distinct.size} boolean props (${[...distinct].slice(0, 5).join(", ")})`)
      }
    }
  }

  // Token drift: literals outside the declared palette/scale, dangling var() refs
  const tok = tokenDriftCtx(projectCtx, localVars, normRel)
  if (tok !== null) {
    const scanText = isCssLike ? blankCssComments(text) : isMarkupLike || /\.svg$/i.test(normRel) ? blankMarkupComments(lines).join("\n") : text
    let fileHasTokenRef = false
    for (const _ of scanText.matchAll(TOKEN_VAR_USE_RE)) {
      fileHasTokenRef = true
      break
    }
    const lineEvents = new Map()
    const addLit = (idx, kind, lit, scale = false, px = null) => {
      if (!lineEvents.has(idx)) lineEvents.set(idx, { colors: [], dims: [] })
      const ev = lineEvents.get(idx)
      if (kind === "color") ev.colors.push(lit)
      else ev.dims.push({ lit, scale, px })
    }
    const addDecls = (prop, value, idx) => {
      const p = String(prop).trim().toLowerCase()
      if (p === "" || p.startsWith("--")) return
      const clean = String(value).replace(TOKEN_URL_STRIP_RE, " ")
      for (const lit of uiColorLiterals(clean)) addLit(idx, "color", lit)
      if (TOKEN_DIM_PROP_RE.test(p)) {
        for (const m of clean.matchAll(TOKEN_PX_RE)) {
          const px = Math.abs(Number(m[1])) * (m[2].toLowerCase() === "rem" ? 16 : 1)
          if (px >= 4) addLit(idx, "dim", m[0], TOKEN_SCALE_PROP_RE.test(p), Math.round(px * 100))
        }
      }
    }

    for (const seg of cssSegments) {
      for (const block of parseCssBlocks(seg.css)) {
        const body = blankCssComments(block.body)
        const baseIdx = seg.offsetLine + block.lineNo - 1
        for (const d of iterDecls(body)) {
          addDecls(d.prop, d.value, baseIdx + countNewlines(body.slice(0, d.off)))
        }
      }
    }

    if (isMarkupLike) {
      for (const m of scanText.matchAll(TOKEN_STYLE_ATTR_RE)) {
        if (jsCommentBefore(scanText, m.index)) continue
        const idx = line_at_offset(scanText, m.index)
        for (const d of iterDecls(m[1] ?? m[2] ?? "")) addDecls(d.prop, d.value, idx)
      }
      for (const m of scanText.matchAll(TOKEN_STYLE_OBJ_RE)) {
        if (jsCommentBefore(scanText, m.index)) continue
        const idx = line_at_offset(scanText, m.index)
        const inner = m[1]
        for (const pm of inner.matchAll(TOKEN_STYLE_PAIR_RE)) {
          const prop = camelToKebab(pm[1])
          const raw = pm[2] ?? pm[3] ?? pm[4] ?? (pm[5] !== undefined ? `${pm[5]}px` : "")
          addDecls(prop, raw, idx)
        }
      }
      for (const m of scanText.matchAll(TOKEN_CLASS_RE)) {
        if (jsCommentBefore(scanText, m.index)) continue
        const idx = line_at_offset(scanText, m.index)
        const attr = m[1] ?? m[2] ?? m[3] ?? m[4] ?? ""
        const strings = m[4] !== undefined
          ? [...attr.matchAll(TOKEN_QUOTED_RE)].map((q) => q[1] ?? q[2] ?? q[3] ?? "")
          : [attr]
        for (const s of strings) {
          for (const rawCls of s.split(/\s+/)) {
            if (rawCls === "") continue
            const cls = stripClassVariants(rawCls)
            if (cls === "") continue
            const arb = TOKEN_ARBITRARY_RE.exec(cls)
            if (arb !== null) {
              const [, prefix, innerRaw] = arb
              const inner = innerRaw.trim()
              for (const lit of uiColorLiterals(inner)) {
                if (TOKEN_COLOR_UTIL_RE.test(prefix)) addLit(idx, "color", lit)
              }
              const dm = TOKEN_ARB_DIM_RE.exec(inner)
              if (dm !== null) {
                const px = Math.abs(Number(dm[1])) * (dm[2].toLowerCase() === "rem" ? 16 : 1)
                if (px >= 4 && TOKEN_DIM_UTIL_RE.test(prefix)) {
                  addLit(idx, "dim", dm[0], TOKEN_SCALE_UTIL_RE.test(prefix) || TOKEN_RADIUS_UTIL_RE.test(prefix), Math.round(px * 100))
                }
              }
              continue
            }
            const base = cls.split("/")[0]
            if (tok.leaves.size > 0) {
              for (const leaf of tok.leaves) {
                if (classHasLeaf(base, leaf)) {
                  fileHasTokenRef = true
                  break
                }
              }
            }
          }
        }
      }
    }

    const tokenFix = (rule) => buildProjectFixHint(rule, projectCtx, null)
    const hardcoded = !tok.isTheme && tok.tokenCount >= 3 && fileHasTokenRef
    const undeclared = !tok.isTheme && tok.colorKeys.size >= 3
    const scaleDrift = !tok.isTheme && tok.dims.size >= 4
    const reported = new Set()
    const emit = (rule, severity, idx, reason) => {
      const key = `${rule}${idx}`
      if (reported.has(key)) return
      reported.add(key)
      push(rule, severity, idx, reason, tokenFix(rule))
    }
    for (const [idxStr, ev] of [...lineEvents.entries()].sort((a, b) => a[0] - b[0])) {
      const idx = Number(idxStr)
      if (hardcoded) {
        if (ev.colors.length > 0) emit("ui/token-hardcoded", "warning", idx, `hardcoded color literal ${ev.colors[0]}`)
        else if (ev.dims.length > 0) emit("ui/token-hardcoded", "warning", idx, `hardcoded dimension literal ${ev.dims[0].lit}`)
      }
      if (undeclared) {
        for (const lit of ev.colors) {
          const c = parseColor(lit, localVars)
          if (c === null) continue
          const spread = Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b)
          if (spread <= 24) continue
          if (!tok.colorKeys.has(`${c.r},${c.g},${c.b}`)) {
            emit("ui/token-undeclared", "warning", idx, `color literal ${lit} is not in the declared palette`)
            break
          }
        }
      }
      if (scaleDrift) {
        for (const d of ev.dims) {
          if (d.scale && !tok.dims.has(d.px)) {
            emit("ui/token-scale-drift", "advisory", idx, `spacing value ${d.lit} does not match the declared scale`)
            break
          }
        }
      }
    }

    if (tok.infra) {
      const seenNames = new Set()
      for (const m of scanText.matchAll(TOKEN_VAR_REF_RE)) {
        if (isMarkupLike && jsCommentBefore(scanText, m.index)) continue
        const name = m[1]
        if (localVars.has(name) || tok.tokMap.has(name) || seenNames.has(name)) continue
        seenNames.add(name)
        const idx = line_at_offset(scanText, m.index)
        push("ui/token-broken-ref", "warning", idx, `var(${name}) is not defined in project tokens or local styles`, tokenFix("ui/token-broken-ref"))
      }
    }
  }

  return findings
}


export function checkUi(paths, root, opts = {}) {
  const excludePaths = opts.excludePaths ?? []
  const genCtx = opts.genCtx ?? null
  const changedFiles = opts.changedFiles instanceof Set ? opts.changedFiles : null
  const projectCtx = loadProjectDesignContext(root, opts.uiAllowTokens ?? [])
  const files = collectUiFiles(paths, root, excludePaths)
  const routeContext = buildUiRouteIndex(root, collectUiRouteSourceFiles(["."], root, excludePaths))
  const routeIndex = routeContext.reliable ? routeContext.index : null
  const findings = []
  for (const problem of projectCtx.problems ?? []) {
    findings.push({
      rel: problem.rel,
      rule: "ui/token-file-unparseable",
      severity: "advisory",
      lineNo: 1,
      lines: [],
      reason: `token file ${problem.rel} is not valid JSON (${problem.detail}); its tokens are treated as absent`,
      fixHint: `fix the JSON syntax in ${problem.rel} or delete the file so token analysis matches reality`,
    })
  }
  for (const file of files) {
    const rel = toRel(root, file)
    if (changedFiles !== null && !changedFiles.has(rel)) continue
    const text = readScannable(file)
    if (text === null) continue
    if (isGeneratedFile(rel, text, genCtx)) continue
    findings.push(...checkUiFile(rel, text, { projectCtx, routeIndex }))
  }
  return findings
}
