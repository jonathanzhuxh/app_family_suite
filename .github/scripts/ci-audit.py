#!/usr/bin/env python3
"""Zero-dependency static CI audit gate for Personal Platform repositories.

Supports:
  --repo <path> --kind <gateway|private|family>
  --cross-repo <workspace_root>
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import py_compile
import re
import shutil
import struct
import subprocess
import sys
import tempfile
from html.parser import HTMLParser
from pathlib import Path

SKIP_DIRS = {".git", "vendor", "node_modules", "__pycache__"}
BINARY_EXTS = {
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico", ".wasm",
    ".woff", ".woff2", ".ttf", ".otf", ".pdf", ".docx", ".zip", ".gz",
}

THEME_COLORS = {
    "gateway": "#2563eb",
    "private": "#0f766e",
    "family": "#b45309",
}

# Irreversible 16-hex SHA-256 prefixes of restricted identifiers/terms.
ALL_PUBLIC_FORBIDDEN_HASHES = {
    "10ef487e48df3a7d", "2e8db3aceb4b0eb0", "36f554b85c73c35e",
    "5d7aab85372630f8", "65f08733a2aacb38", "6c5ddba631ee8665",
    "8a7d1e3397696929", "b76a0056de59730f", "dca39007cb4e1361",
}
GATEWAY_FORBIDDEN_HASHES = {
    "668364898fcaeb9e", "b0d8eb315570a6a8", "e3c16d0604d6ed5a", "f83e037a8aa3b286",
}
PRIVATE_FORBIDDEN_HASHES = {"b0d8eb315570a6a8"}
FAMILY_FORBIDDEN_HASHES = {"668364898fcaeb9e"}

LOCAL_PATH_RE = re.compile(r"(?<![A-Za-z0-9_.])/(?:Users|home)/[A-Za-z0-9._-]+")
WIN_PATH_RE = re.compile(r"(?i)(?<![A-Za-z0-9_])[A-Z]:\\Users\\[A-Za-z0-9._-]+")
TOKEN_PATTERNS = (
    ("gh_token", re.compile(r"\bgh[pous]_[A-Za-z0-9]{20,}\b")),
    ("github_pat", re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b")),
    ("google_api_key", re.compile(r"\bAI" + r"za[0-9A-Za-z_-]{20,}\b")),
)
GATEWAY_REPO_PREFIX_RE = re.compile(r"\b(?:me" + r"ta|back" + r"up)_[a-z0-9_-]+\b", re.I)

GATEWAY_DOM_API_RE = re.compile(
    r"\b(?:fetch\s*\(|XMLHttpRequest|WebSocket|indexedDB|crypto\.subtle)\b"
)
GATEWAY_FORM_TAG_RE = re.compile(r"<(?:form|input|select|textarea)(?=[\s>/])", re.I)

DANGEROUS_JS_PATTERNS = (
    ("eval()", re.compile(r"\beval\s*\(")),
    ("new Function()", re.compile(r"\bnew\s+Function\s*\(")),
    ("document.write()", re.compile(r"\bdocument\.write\s*\(")),
)

QUERY_VER_RE = re.compile(r"\?v=([A-Za-z0-9._-]+)")
CSS_COMMENT_RE = re.compile(r"/\*.*?\*/", re.S)
CSS_BLOCK_RE = re.compile(r"([^{}]+)\{([^{}]*)\}")
BODY_SELECTOR_RE = re.compile(r"(?:^|[\s,])body(?:\s*$|[\s,:.[])", re.I)
OVERFLOW_X_HIDDEN_RE = re.compile(r"\boverflow-x\s*:\s*hidden\b", re.I)


class HtmlAuditParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.metas: list[dict[str, str]] = []
        self.links: list[tuple[int, str, str, str]] = []
        self.target_blanks: list[tuple[int, str, str]] = []
        self.inline_handlers: list[tuple[int, str, str]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        line, _ = self.getpos()
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        if tag.lower() == "meta":
            self.metas.append(attr_map)
        for k, v in attrs:
            kl = k.lower()
            if kl in ("href", "src") and v is not None:
                self.links.append((line, tag.lower(), kl, v))
            if kl.startswith("on") and len(kl) > 2:
                self.inline_handlers.append((line, tag.lower(), kl))
        if attr_map.get("target", "").lower() == "_blank":
            self.target_blanks.append((line, tag.lower(), attr_map.get("rel", "")))


VOID_HTML_TAGS = {
    "area", "base", "br", "col", "embed", "hr", "img", "input",
    "link", "meta", "param", "source", "track", "wbr",
}
FORBIDDEN_TOPBAR_LOCK_IDS = {"lock-btn", "career-lock", "lockBtn"}
EXCLUDED_SUITE_LAYOUT_FILES = {"index.html", "modules/boards/doc.html"}
EXCLUDED_SUITE_LAYOUT_PREFIXES = ("login/", "recovery/", "auth/login/", "auth/recovery/")


class SuiteTopBarAuditParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.tag_stack: list[tuple[str, bool]] = []
        self.violations: list[tuple[int, str]] = []

    def _inspect_tag(self, tag: str, attrs: list[tuple[str, str | None]], push: bool) -> None:
        line, _ = self.getpos()
        tl = tag.lower()
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        el_id = attr_map.get("id", "")
        classes = set(attr_map.get("class", "").split())
        in_main = any(t == "main" for t, _ in self.tag_stack)
        starts_topbar = (
            el_id == "project-bar"
            or "project-shell-bar" in classes
            or (tl == "header" and not in_main)
        )
        in_topbar = starts_topbar or any(tb for _, tb in self.tag_stack)
        if in_topbar:
            if el_id in FORBIDDEN_TOPBAR_LOCK_IDS:
                self.violations.append((line, f"forbidden lock button id='{el_id}' in top bar"))
            if "project-shell-member" in classes:
                self.violations.append((line, "forbidden 'project-shell-member' badge in top bar"))
        if push and tl not in VOID_HTML_TAGS:
            self.tag_stack.append((tl, starts_topbar))

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self._inspect_tag(tag, attrs, push=True)

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self._inspect_tag(tag, attrs, push=False)

    def handle_endtag(self, tag: str) -> None:
        tl = tag.lower()
        for idx in range(len(self.tag_stack) - 1, -1, -1):
            if self.tag_stack[idx][0] == tl:
                del self.tag_stack[idx:]
                break


class AuditResult:
    def __init__(self, label: str) -> None:
        self.label = label
        self.failures: list[str] = []
        self.warnings: list[str] = []
        self.passed_rules: list[str] = []

    def fail(self, rule: str, msg: str) -> None:
        self.failures.append(f"[{rule}] {msg}")

    def warn(self, rule: str, msg: str) -> None:
        self.warnings.append(f"[{rule}] {msg}")

    def ok(self, rule: str, detail: str = "") -> None:
        self.passed_rules.append(f"{rule}" + (f" ({detail})" if detail else ""))


def iter_files(root: Path, include_vendor: bool = False) -> list[Path]:
    out: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(
            d for d in dirnames
            if d not in SKIP_DIRS or (include_vendor and d == "vendor")
        )
        for fname in sorted(filenames):
            out.append(Path(dirpath) / fname)
    return out


def is_text_candidate(path: Path) -> bool:
    if path.suffix.lower() in BINARY_EXTS:
        return False
    if path.name.endswith(".enc.json") or path.name.endswith("-key.json"):
        return False
    return True


def read_text_safe(path: Path) -> str | None:
    try:
        data = path.read_bytes()
    except OSError:
        return None
    if b"\x00" in data[:4096]:
        return None
    return data.decode("utf-8", errors="replace")


def short_sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def find_forbidden_hashes(text: str, forbidden_hashes: set[str]) -> list[str]:
    lowered = text.lower()
    words = re.findall(r"[a-z0-9]+(?:[_-][a-z0-9]+)*", lowered)
    hits: list[str] = []
    checked: set[str] = set()
    for i, w in enumerate(words):
        candidates = [w]
        if i + 1 < len(words):
            candidates.append(f"{w} {words[i + 1]}")
        for c in candidates:
            if c in checked:
                continue
            checked.add(c)
            if short_sha256(c) in forbidden_hashes:
                hits.append(short_sha256(c))
    return hits


def check_rule_1_privacy(root: Path, kind: str, files: list[Path], res: AuditResult) -> None:
    rule = "R1:privacy_credentials"
    before = len(res.failures)
    forbidden_hashes = set(ALL_PUBLIC_FORBIDDEN_HASHES)
    if kind == "gateway":
        forbidden_hashes |= GATEWAY_FORBIDDEN_HASHES
    elif kind == "private":
        forbidden_hashes |= PRIVATE_FORBIDDEN_HASHES
    elif kind == "family":
        forbidden_hashes |= FAMILY_FORBIDDEN_HASHES

    scanned = 0
    for p in files:
        if not is_text_candidate(p):
            continue
        txt = read_text_safe(p)
        if txt is None:
            continue
        scanned += 1
        rel = p.relative_to(root)
        for lineno, line in enumerate(txt.splitlines(), 1):
            if LOCAL_PATH_RE.search(line) or WIN_PATH_RE.search(line):
                res.fail(rule, f"{rel}:{lineno} contains local filesystem path")
            for tok_name, tok_re in TOKEN_PATTERNS:
                if tok_re.search(line):
                    res.fail(rule, f"{rel}:{lineno} contains hardcoded {tok_name}")
            if kind == "gateway" and GATEWAY_REPO_PREFIX_RE.search(line):
                res.fail(rule, f"{rel}:{lineno} exposes private repo identifier in gateway")
        hash_hits = find_forbidden_hashes(txt, forbidden_hashes)
        if hash_hits:
            res.fail(rule, f"{rel} matches restricted term hash(es): {','.join(sorted(set(hash_hits)))}")

    if len(res.failures) == before:
        res.ok(rule, f"{scanned} files")


def check_rule_2_gateway_boundary(root: Path, kind: str, files: list[Path], res: AuditResult) -> None:
    rule = "R2:gateway_boundary"
    if kind != "gateway":
        res.ok(rule, "n/a")
        return
    before = len(res.failures)
    scanned = 0
    for p in files:
        if p.suffix.lower() not in {".html", ".js"}:
            continue
        txt = read_text_safe(p)
        if txt is None:
            continue
        scanned += 1
        rel = p.relative_to(root)
        for lineno, line in enumerate(txt.splitlines(), 1):
            if GATEWAY_FORM_TAG_RE.search(line):
                res.fail(rule, f"{rel}:{lineno} interactive form control forbidden in gateway")
            if GATEWAY_DOM_API_RE.search(line):
                res.fail(rule, f"{rel}:{lineno} dynamic network/storage/crypto API forbidden in gateway")
    if len(res.failures) == before:
        res.ok(rule, f"{scanned} html/js files")


def check_rule_3_size_fragments(root: Path, files: list[Path], res: AuditResult) -> None:
    rule = "R3:size_fragments"
    before = len(res.failures)
    checked = 0
    for p in files:
        suf = p.suffix.lower()
        if suf not in {".html", ".css", ".js"}:
            continue
        txt = read_text_safe(p)
        if txt is None:
            continue
        checked += 1
        lines = len(txt.splitlines())
        rel = p.relative_to(root)
        if lines >= 1000:
            res.fail(rule, f"{rel} has {lines} lines (>= 1000 hard limit)")
        elif lines < 20:
            if suf in {".js", ".css"}:
                res.fail(rule, f"{rel} has {lines} lines (< 20 code fragment limit)")
            else:
                res.warn(rule, f"{rel} has {lines} lines (< 20 lines minimal html)")
    if len(res.failures) == before:
        res.ok(rule, f"{checked} files")


def check_rule_4_link_dom_safety(root: Path, files: list[Path], res: AuditResult) -> None:
    rule = "R4:link_dom_safety"
    before = len(res.failures)
    checked = 0
    for p in files:
        suf = p.suffix.lower()
        if suf not in {".html", ".js"}:
            continue
        txt = read_text_safe(p)
        if txt is None:
            continue
        checked += 1
        rel = p.relative_to(root)
        lines = txt.splitlines()

        for lineno, line in enumerate(lines, 1):
            for name, pat in DANGEROUS_JS_PATTERNS:
                if pat.search(line):
                    res.fail(rule, f"{rel}:{lineno} uses forbidden {name}")

        if suf == ".html":
            parser = HtmlAuditParser()
            parser.feed(txt)
            for line, tag, rel_val in parser.target_blanks:
                tokens = set(rel_val.lower().split())
                if "noopener" not in tokens or "noreferrer" not in tokens:
                    res.fail(rule, f"{rel}:{line} <{tag} target='_blank'> missing rel='noopener noreferrer'")
            for line, tag, attr in parser.inline_handlers:
                res.fail(rule, f"{rel}:{line} <{tag} {attr}=...> inline event handler forbidden")
        else:
            for idx, line in enumerate(lines):
                if re.search(r"target\s*=\s*['\"]_blank['\"]", line):
                    window = "\n".join(lines[max(0, idx - 1): min(len(lines), idx + 2)]).lower()
                    if "noopener" not in window or "noreferrer" not in window:
                        res.fail(rule, f"{rel}:{idx + 1} JS template target='_blank' missing noopener noreferrer")
                if re.search(r"\.target\s*=\s*['\"]_blank['\"]", line):
                    window = "\n".join(lines[max(0, idx - 3): min(len(lines), idx + 4)]).lower()
                    if "noopener" not in window or "noreferrer" not in window:
                        res.fail(rule, f"{rel}:{idx + 1} JS .target = '_blank' missing .rel noopener noreferrer")

    if len(res.failures) == before:
        res.ok(rule, f"{checked} html/js files")


def check_rule_5_service_worker(root: Path, kind: str, files: list[Path], res: AuditResult) -> None:
    rule = "R5:service_worker"
    if kind not in {"private", "family"}:
        res.ok(rule, "n/a")
        return
    before = len(res.failures)
    sw_path = root / "sw.js"
    sw_core_dir = "frame" if kind == "family" else "shared"
    sw_core_rel = f"{sw_core_dir}/sw-core.js"
    sw_core_path = root / sw_core_dir / "sw-core.js"
    if not sw_path.is_file():
        res.fail(rule, "missing root sw.js")
        return
    if not sw_core_path.is_file():
        res.fail(rule, f"missing {sw_core_rel}")
        return

    sw_txt = read_text_safe(sw_path) or ""
    sw_core_txt = read_text_safe(sw_core_path) or ""

    if not re.search(rf"importScripts\([^)]*{re.escape(sw_core_rel)}", sw_txt):
        res.fail(rule, f"sw.js must importScripts {sw_core_rel}")
    if "initShellServiceWorker" not in sw_txt:
        res.fail(rule, "sw.js must invoke initShellServiceWorker()")
    if not re.search(rf"cacheName\s*:\s*['\"]{kind}-[^'\"]+-shell-v\d+['\"]", sw_txt):
        res.fail(rule, f"sw.js cacheName must match '{kind}-...-shell-vN'")

    required_sw_core_guards = (
        ("origin check", "url.origin !== self.location.origin"),
        ("private prefix exclusion", "/private/"),
        ("enc/key json exclusion", r"(\.enc|-key)\.json"),
        ("vault.json exclusion", r"vault\.json"),
    )
    for label, marker in required_sw_core_guards:
        if marker not in sw_core_txt:
            res.fail(rule, f"{sw_core_rel} missing {label} ({marker})")

    m_shell = re.search(r"shellUrls\s*:\s*\[(.*?)\]", sw_txt, re.S)
    if not m_shell:
        res.fail(rule, "sw.js missing shellUrls array")
        shell_urls: list[str] = []
    else:
        shell_urls = re.findall(r"['\"]([^'\"]+)['\"]", m_shell.group(1))
        if not shell_urls:
            res.fail(rule, "sw.js shellUrls array is empty")

    for u in shell_urls:
        if u.startswith(("http://", "https://", "//")):
            res.fail(rule, f"sw.js shellUrls contains cross-origin URL: {u}")
            continue
        clean = u.split("?", 1)[0].split("#", 1)[0]
        if re.search(r"(\.enc|-key)\.json$|/vault\.json$|^/private/|^/family/", clean, re.I):
            res.fail(rule, f"sw.js shellUrls contains sensitive URL: {u}")
            continue
        rel = clean[2:] if clean.startswith("./") else clean.lstrip("/")
        target = (root / rel).resolve()
        if not target.is_relative_to(root.resolve()):
            res.fail(rule, f"sw.js shellUrls escapes repo root: {u}")
            continue
        if rel == "" or clean.endswith("/"):
            ok = (target / "index.html").is_file()
        else:
            ok = target.is_file()
        if not ok:
            res.fail(rule, f"sw.js shellUrls target missing on disk: {u}")

    versions: dict[str, list[str]] = {}
    for p in files:
        if p.suffix.lower() not in {".html", ".css", ".js"}:
            continue
        if ".github" in p.parts:
            continue
        txt = read_text_safe(p)
        if not txt:
            continue
        for m in QUERY_VER_RE.finditer(txt):
            versions.setdefault(m.group(1), []).append(str(p.relative_to(root)))

    if not versions:
        res.fail(rule, "no ?v= cache-busting query versions found")
    elif len(versions) > 1:
        summary = ", ".join(f"v={k} ({len(v)} refs)" for k, v in sorted(versions.items()))
        res.fail(rule, f"inconsistent ?v= versions across repo: {summary}")

    if len(res.failures) == before:
        ver = next(iter(versions.keys()), "?")
        res.ok(rule, f"{len(shell_urls)} shellUrls, uniform ?v={ver}")


def read_png_info(path: Path) -> tuple[int, int, int, int] | None:
    try:
        data = path.read_bytes()
    except OSError:
        return None
    if len(data) < 26 or data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
        return None
    w, h, bit_depth, color_type = struct.unpack(">IIBB", data[16:26])
    return w, h, bit_depth, color_type


def check_rule_6_pwa_manifest(root: Path, kind: str, res: AuditResult) -> None:
    rule = "R6:pwa_manifest_icons"
    before = len(res.failures)
    mf_path = root / "manifest.webmanifest"
    if not mf_path.is_file():
        res.fail(rule, "missing manifest.webmanifest")
        return
    try:
        mf = json.loads(mf_path.read_text(encoding="utf-8"))
    except Exception as exc:
        res.fail(rule, f"invalid JSON in manifest.webmanifest: {exc}")
        return
    if not isinstance(mf, dict):
        res.fail(rule, "manifest.webmanifest root must be JSON object")
        return

    expected_theme = THEME_COLORS[kind]
    actual_theme = str(mf.get("theme_color", "")).lower()
    if actual_theme != expected_theme:
        res.fail(rule, f"manifest theme_color '{actual_theme}' != expected '{expected_theme}'")

    icon_specs = (
        ("assets/apple-touch-icon.png", 180, 180, True),
        ("assets/icon-192.png", 192, 192, True),
        ("assets/icon-512.png", 512, 512, True),
    )
    for rel_icon, exp_w, exp_h, require_rgb in icon_specs:
        ip = root / rel_icon
        if not ip.is_file():
            res.fail(rule, f"missing icon {rel_icon}")
            continue
        info = read_png_info(ip)
        if not info:
            res.fail(rule, f"{rel_icon} is not a valid PNG")
            continue
        w, h, _, ctype = info
        if (w, h) != (exp_w, exp_h):
            res.fail(rule, f"{rel_icon} size {w}x{h} != {exp_w}x{exp_h}")
        if require_rgb and ctype != 2:
            res.fail(rule, f"{rel_icon} PNG color_type={ctype} != 2 (must be opaque RGB)")

    icons = mf.get("icons")
    if not isinstance(icons, list):
        res.fail(rule, "manifest.webmanifest missing icons array")
    else:
        sizes_found: set[str] = set()
        for item in icons:
            if not isinstance(item, dict):
                continue
            src = str(item.get("src", ""))
            sz = str(item.get("sizes", ""))
            sizes_found.add(sz)
            if src:
                target = root / src.lstrip("/")
                if not target.is_file():
                    res.fail(rule, f"manifest icon src missing on disk: {src}")
        for req_sz in ("192x192", "512x512"):
            if req_sz not in sizes_found:
                res.fail(rule, f"manifest.webmanifest missing {req_sz} icon entry")

    if len(res.failures) == before:
        res.ok(rule, f"theme_color={expected_theme}, icons 180/192/512 RGB PNG")


def check_rule_7_html_sec_links(root: Path, kind: str, files: list[Path], res: AuditResult) -> None:
    rule = "R7:html_security_links"
    before = len(res.failures)
    html_files = [p for p in files if p.suffix.lower() == ".html"]
    root_resolved = root.resolve()

    for p in html_files:
        txt = read_text_safe(p)
        if txt is None:
            continue
        rel = p.relative_to(root)
        parser = HtmlAuditParser()
        parser.feed(txt)

        csp = ""
        has_noindex = False
        has_noref = False
        for m in parser.metas:
            if m.get("http-equiv", "").lower() == "content-security-policy":
                csp = m.get("content", "")
            if m.get("name", "").lower() == "robots" and "noindex" in m.get("content", "").lower():
                has_noindex = True
            if m.get("name", "").lower() == "referrer" and "no-referrer" in m.get("content", "").lower():
                has_noref = True

        if not csp:
            res.fail(rule, f"{rel} missing Content-Security-Policy meta tag")
        else:
            is_offline_doc_viewer = (
                rel.as_posix() == "modules/boards/doc.html"
                and "connect-src 'none'" in csp
                and "'unsafe-eval'" not in csp
                and 'sandbox="allow-scripts"' in txt
                and "allow-same-origin" not in txt
            )
            if "'unsafe-eval'" in csp or ("'unsafe-inline'" in csp and not is_offline_doc_viewer):
                res.fail(rule, f"{rel} CSP contains forbidden 'unsafe-inline'/'unsafe-eval'")
            if "object-src 'none'" not in csp:
                res.fail(rule, f"{rel} CSP missing object-src 'none'")

        if kind in {"private", "family"}:
            if not has_noindex:
                res.fail(rule, f"{rel} missing <meta name='robots' content='noindex...'>")
            if not has_noref:
                res.fail(rule, f"{rel} missing <meta name='referrer' content='no-referrer'>")

        for line, tag, attr, val in parser.links:
            if not val or val.startswith(("http://", "https://", "//", "data:", "blob:", "mailto:", "tel:", "#", "javascript:")):
                continue
            clean = val.split("?", 1)[0].split("#", 1)[0]
            if not clean:
                continue
            if clean.startswith("/"):
                target = (root_resolved / clean.lstrip("/")).resolve()
            else:
                target = (p.parent / clean).resolve()
            if not target.is_relative_to(root_resolved):
                res.fail(rule, f"{rel}:{line} <{tag} {attr}='{val}'> escapes repo root")
                continue
            if clean.endswith("/"):
                ok = (target / "index.html").is_file()
            else:
                ok = target.is_file() or (target.is_dir() and (target / "index.html").is_file())
            if not ok:
                res.fail(rule, f"{rel}:{line} broken local link <{tag} {attr}='{val}'>")

    if len(res.failures) == before:
        res.ok(rule, f"{len(html_files)} html files")


def check_rule_8_css_design(root: Path, files: list[Path], res: AuditResult) -> None:
    rule = "R8:css_design"
    before = len(res.failures)
    css_files = [p for p in files if p.suffix.lower() == ".css"]
    has_reduced_motion = False

    for p in css_files:
        txt = read_text_safe(p)
        if txt is None:
            continue
        rel = p.relative_to(root)
        stripped = CSS_COMMENT_RE.sub("", txt)
        if "prefers-reduced-motion" in stripped:
            has_reduced_motion = True
        for m in CSS_BLOCK_RE.finditer(stripped):
            selector, body = m.group(1), m.group(2)
            if BODY_SELECTOR_RE.search(selector) and OVERFLOW_X_HIDDEN_RE.search(body):
                res.fail(rule, f"{rel} sets overflow-x: hidden on body (breaks sticky chrome)")

    if css_files and not has_reduced_motion:
        res.fail(rule, "no CSS file defines @media (prefers-reduced-motion: ...)")

    if len(res.failures) == before:
        res.ok(rule, f"{len(css_files)} css files")


def check_rule_9_syntax(root: Path, files: list[Path], res: AuditResult) -> None:
    rule = "R9:syntax"
    before = len(res.failures)
    has_node = shutil.which("node") is not None
    has_bash = shutil.which("bash") is not None
    counts = {"js": 0, "json": 0, "py": 0, "sh": 0}

    with tempfile.NamedTemporaryFile(suffix=".pyc", delete=True) as tmp_pyc:
        for p in files:
            suf = p.suffix.lower()
            rel = p.relative_to(root)
            if suf == ".js":
                counts["js"] += 1
                if not has_node:
                    res.warn(rule, f"node not found; skipped {rel}")
                    continue
                proc = subprocess.run(
                    ["node", "--check", str(p)],
                    capture_output=True,
                    text=True,
                )
                if proc.returncode != 0:
                    err = (proc.stderr or proc.stdout).strip().splitlines()[:3]
                    res.fail(rule, f"node --check failed on {rel}: {' | '.join(err)}")
            elif suf in {".json", ".webmanifest"}:
                counts["json"] += 1
                try:
                    json.loads(p.read_text(encoding="utf-8"))
                except Exception as exc:
                    res.fail(rule, f"invalid JSON in {rel}: {exc}")
            elif suf == ".py":
                counts["py"] += 1
                try:
                    py_compile.compile(str(p), cfile=tmp_pyc.name, doraise=True)
                except py_compile.PyCompileError as exc:
                    res.fail(rule, f"py_compile failed on {rel}: {exc.msg}")
            elif suf == ".sh":
                counts["sh"] += 1
                if not has_bash:
                    res.warn(rule, f"bash not found; skipped {rel}")
                    continue
                proc = subprocess.run(
                    ["bash", "-n", str(p)],
                    capture_output=True,
                    text=True,
                )
                if proc.returncode != 0:
                    res.fail(rule, f"bash -n failed on {rel}: {proc.stderr.strip()}")

    if len(res.failures) == before:
        res.ok(
            rule,
            f"js={counts['js']}, json={counts['json']}, py={counts['py']}, sh={counts['sh']}",
        )


def check_rule_11_suite_layout_bar(root: Path, kind: str, files: list[Path], res: AuditResult) -> None:
    rule = "R11:suite_layout_bar"
    if kind not in {"private", "family"}:
        res.ok(rule, "n/a")
        return
    before = len(res.failures)
    checked = 0
    for p in files:
        if p.suffix.lower() != ".html":
            continue
        rel_posix = p.relative_to(root).as_posix()
        if rel_posix in EXCLUDED_SUITE_LAYOUT_FILES or rel_posix.startswith(EXCLUDED_SUITE_LAYOUT_PREFIXES):
            continue
        txt = read_text_safe(p)
        if txt is None:
            continue
        checked += 1
        parser = SuiteTopBarAuditParser()
        parser.feed(txt)
        for line, msg in parser.violations:
            res.fail(rule, f"{rel_posix}:{line} {msg}")
    if len(res.failures) == before:
        res.ok(rule, f"{checked} submodule html files")


def audit_single_repo(repo_path: Path, kind: str) -> AuditResult:
    res = AuditResult(f"{repo_path.name} ({kind})")
    if not repo_path.is_dir():
        res.fail("repo", f"directory does not exist: {repo_path}")
        return res
    files = iter_files(repo_path, include_vendor=False)
    check_rule_1_privacy(repo_path, kind, files, res)
    check_rule_2_gateway_boundary(repo_path, kind, files, res)
    check_rule_3_size_fragments(repo_path, files, res)
    check_rule_4_link_dom_safety(repo_path, files, res)
    check_rule_5_service_worker(repo_path, kind, files, res)
    check_rule_6_pwa_manifest(repo_path, kind, res)
    check_rule_7_html_sec_links(repo_path, kind, files, res)
    check_rule_8_css_design(repo_path, files, res)
    # Include vault.json / *.enc.json in syntax check too (already in `files`)
    check_rule_9_syntax(repo_path, files, res)
    check_rule_11_suite_layout_bar(repo_path, kind, files, res)
    return res


def run_private_extension(workspace_root: Path, ext_path: Path) -> list[AuditResult]:
    results: list[AuditResult] = []
    cfg = json.loads(ext_path.read_text(encoding="utf-8"))

    # 1. Scan 3 public repos for plaintext sensitive terms configured in private ext
    ext_res = AuditResult("cross-repo:private-leak-ext")
    rule = "R1-ext:sensitive_terms"
    repo_kinds = cfg.get("public_repos", {})
    global_terms = [t.lower() for t in cfg.get("global_forbidden_terms", [])]
    per_kind_terms = {
        k: [t.lower() for t in v]
        for k, v in cfg.get("kind_forbidden_terms", {}).items()
    }
    scanned = 0
    for repo_name, kind in repo_kinds.items():
        repo_dir = workspace_root / repo_name
        if not repo_dir.is_dir():
            ext_res.fail(rule, f"missing repo {repo_dir}")
            continue
        terms = global_terms + per_kind_terms.get(kind, [])
        for p in iter_files(repo_dir, include_vendor=False):
            if not is_text_candidate(p):
                continue
            txt = read_text_safe(p)
            if txt is None:
                continue
            scanned += 1
            low = txt.lower()
            rel = p.relative_to(workspace_root)
            for term in terms:
                if term in low:
                    ext_res.fail(rule, f"{rel} contains restricted term '{term}'")
    if not ext_res.failures:
        ext_res.ok(rule, f"{scanned} files scanned against {len(global_terms)}+ terms")
    results.append(ext_res)

    # 2. Check private workspace repo for hardcoded tokens & syntax
    priv_repo_name = cfg.get("private_workspace_repo")
    if priv_repo_name:
        priv_dir = workspace_root / priv_repo_name
        if priv_dir.is_dir():
            ws_res = AuditResult(f"{priv_repo_name} (private-ext)")
            files = iter_files(priv_dir, include_vendor=False)
            before = len(ws_res.failures)
            tok_scanned = 0
            for p in files:
                if p.name == ext_path.name or not is_text_candidate(p):
                    continue
                txt = read_text_safe(p)
                if txt is None:
                    continue
                tok_scanned += 1
                rel = p.relative_to(priv_dir)
                for lineno, line in enumerate(txt.splitlines(), 1):
                    for tok_name, tok_re in TOKEN_PATTERNS:
                        if tok_re.search(line):
                            ws_res.fail("R1-ext:tokens", f"{rel}:{lineno} contains hardcoded {tok_name}")
            if len(ws_res.failures) == before:
                ws_res.ok("R1-ext:tokens", f"{tok_scanned} files")
            check_rule_9_syntax(priv_dir, files, ws_res)
            results.append(ws_res)

    return results


def discover_cross_repo_targets(workspace_root: Path, ext_path: Path) -> list[tuple[Path, str]]:
    if ext_path.is_file():
        cfg = json.loads(ext_path.read_text(encoding="utf-8"))
        return [
            (workspace_root / name, kind)
            for name, kind in cfg.get("public_repos", {}).items()
        ]
    color_to_kind = {v: k for k, v in THEME_COLORS.items()}
    found: list[tuple[Path, str]] = []
    for child in sorted(workspace_root.iterdir()):
        if not child.is_dir():
            continue
        mf = child / "manifest.webmanifest"
        if not mf.is_file():
            continue
        try:
            data = json.loads(mf.read_text(encoding="utf-8"))
            kind = color_to_kind.get(str(data.get("theme_color", "")).lower())
            if kind:
                found.append((child, kind))
        except Exception:
            continue
    return found


def audit_cross_repo(workspace_root: Path) -> list[AuditResult]:
    ext_path = Path(__file__).resolve().parent / "ci-audit-private.json"
    targets = discover_cross_repo_targets(workspace_root, ext_path)
    results = [audit_single_repo(repo_dir, kind) for repo_dir, kind in targets]
    if ext_path.is_file():
        results.extend(run_private_extension(workspace_root, ext_path))
    return results


def print_report(results: list[AuditResult]) -> int:
    total_fail = 0
    total_warn = 0
    for res in results:
        status = "PASS" if not res.failures else "FAIL"
        print(f"=== {res.label}: {status} ===")
        for ok_msg in res.passed_rules:
            print(f"  [PASS] {ok_msg}")
        for warn_msg in res.warnings:
            total_warn += 1
            print(f"  [WARN] {warn_msg}")
        for fail_msg in res.failures:
            total_fail += 1
            print(f"  [FAIL] {fail_msg}")
    print(f"SUMMARY: targets={len(results)} failures={total_fail} warnings={total_warn}")
    return 1 if total_fail else 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Static CI audit gate for Personal Platform repos.")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--repo", type=Path, help="Path to a single repository root")
    group.add_argument("--cross-repo", type=Path, help="Path to workspace root containing all repos")
    parser.add_argument(
        "--kind",
        choices=("gateway", "private", "family"),
        help="Repository kind (required with --repo)",
    )
    args = parser.parse_args()

    if args.repo is not None:
        if not args.kind:
            parser.error("--kind is required when using --repo")
        results = [audit_single_repo(args.repo.resolve(), args.kind)]
    else:
        results = audit_cross_repo(args.cross_repo.resolve())

    return print_report(results)


if __name__ == "__main__":
    sys.exit(main())
