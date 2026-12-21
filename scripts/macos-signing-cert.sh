#!/usr/bin/env bash
#
# macos-signing-cert.sh —— 一次性生成本地「自签名代码签名证书」，为 AI 小说工坊桌面 App 提供稳定签名身份
#
# ─────────────────────────── 为什么需要它（核心原因） ───────────────────────────
# 不签名的 App 在 macOS 上是 ad-hoc 签名，其身份锚点是二进制的 cdhash —— 每次重新构建都会变。
# 而 macOS 钥匙串条目的 ACL 绑定「写入者」的签名身份：App 把 API Key 存进钥匙串后，ACL 记录的是
# 当时那个 ad-hoc 身份。一旦更新（cdhash 变了），钥匙串就认不出新版本，于是：
#   → 用户每次更新后一打开 App，就被弹「想要使用你储存在钥匙串中的机密信息」，还要输登录密码。
# 用一张**自签名证书**做代码签名后，身份锚定在「证书」而非 cdhash，跨版本稳定不变，
# 钥匙串 ACL 就一直有效 —— 更新后不再反复弹授权框。
#
# 注意：本脚本只解决「身份稳定 / 钥匙串授权」问题，**不做 Apple 公证**。首次安装仍需用户
# 手动绕过 Gatekeeper（系统设置里允许，或 xattr -dr com.apple.quarantine）。
#
# ─────────────────────────────── 使用方式 ───────────────────────────────
#   1) 在本机运行：bash scripts/macos-signing-cert.sh
#      → 会在独立 keychain（默认 ai-novel-studio-signing.keychain-db）中创建/复用证书，
#        并导出 build/macos-signing/cert.p12 与 cert.p12.base64（供 CI 使用）。
#   2) 把 cert.p12.base64 的**内容**存成 GitHub Actions secret：
#        APPLE_SIGNING_CERT_P12_BASE64
#   3) 把证书 CN 存成 GitHub Actions variable（或 secret）：
#        APPLE_SIGNING_IDENTITY      （默认 AI Novel Studio Self Signed）
#
# 幂等：证书已存在则跳过生成（重复生成会再破坏身份连续性，务必复用同一张）。
# 安全：本脚本不会把任何私钥/证书内容打到日志；导出目录含私钥，已在 .gitignore 忽略。
#
set -euo pipefail

# ── 可调参数（用环境变量覆盖） ──────────────────────────────────────────────
CN="${SIGNING_CERT_CN:-AI Novel Studio Self Signed}"
IDENTIFIER="${SIGNING_CERT_IDENTIFIER:-com.ainovelstudio.desktop}"
ORG="${SIGNING_CERT_ORG:-AI Novel Studio}"
COUNTRY="${SIGNING_CERT_COUNTRY:-CN}"
YEARS="${SIGNING_CERT_YEARS:-10}"
KEYCHAIN_NAME="${SIGNING_KEYCHAIN_NAME:-ai-novel-studio-signing.keychain-db}"
KEYCHAIN_PASS="${SIGNING_KEYCHAIN_PASS:-ainovelstudio}"   # 独立 keychain 的口令（仅本机，非机密资产）
OUT_DIR="${SIGNING_OUT_DIR:-build/macos-signing}"
P12_PASS="${SIGNING_P12_PASS:-ainovelstudio}"            # .p12 导出口令（需与 CI 导入时一致或用空）

info() { printf '\033[1;34m[info]\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m[ok]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[warn]\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m[error]\033[0m %s\n' "$*" >&2; exit 1; }

command -v openssl >/dev/null 2>&1 || die "缺少 openssl"
command -v security >/dev/null 2>&1 || die "缺少 macOS security 工具（需在 macOS 上运行）"

KEYCHAIN_PATH="$HOME/Library/Keychains/$KEYCHAIN_NAME"

# ── 1) 幂等检查：证书是否已存在于该 keychain（或 login keychain） ──────────────
already_exists() {
  # 先查独立 keychain（若已存在）
  if [ -f "$KEYCHAIN_PATH" ]; then
    if security find-certificate -c "$CN" "$KEYCHAIN_PATH" >/dev/null 2>&1; then
      return 0
    fi
  fi
  # 再查默认搜索列表里是否已有同名证书 + 私钥
  if security find-identity -v -p codesigning 2>/dev/null | grep -F "\"$CN\"" >/dev/null 2>&1; then
    return 0
  fi
  return 1
}

if already_exists; then
  ok "检测到已存在签名证书「${CN}」，跳过生成（保持身份连续性）。"
  # 若独立 keychain 已存在，确保它在搜索列表且被解锁，便于本机 codesign 使用
  if [ -f "$KEYCHAIN_PATH" ]; then
    security unlock-keychain -p "$KEYCHAIN_PASS" "$KEYCHAIN_PATH" 2>/dev/null || true
    security list-keychains -d user | grep -F "$KEYCHAIN_NAME" >/dev/null 2>&1 \
      || security list-keychains -d user -s "$(security list-keychains -d user | tr -d '\"')" "$KEYCHAIN_PATH" >/dev/null 2>&1 || true
  fi
  warn "如需导出给 CI，可找到现有 .p12；本脚本不会重复生成以免破坏身份连续性。"
  exit 0
fi

# ── 2) 生成自签名证书（含 codeSigning EKU，10 年有效） ───────────────────────
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

info "生成私钥与自签名证书（CN=$CN, ${YEARS} 年, 含 extendedKeyUsage=codeSigning）…"
# codeSigning EKU 是必需的：不带它 codesign 不认该证书为合法签名身份。
cat > "$TMP/cert.cnf" <<EOF
[ req ]
distinguished_name = dn
x509_extensions    = ext
prompt             = no

[ dn ]
CN = $CN
O  = $ORG
C  = $COUNTRY
UID = $IDENTIFIER

[ ext ]
basicConstraints       = critical,CA:false
keyUsage               = critical,digitalSignature
extendedKeyUsage       = critical,codeSigning
subjectKeyIdentifier   = hash
EOF

openssl req -x509 -newkey rsa:2048 -sha256 -days "$((YEARS * 365))" -nodes \
  -keyout "$TMP/cert.key" -out "$TMP/cert.crt" -config "$TMP/cert.cnf" >/dev/null 2>&1 \
  || die "openssl 生成证书失败"

# 打包为 p12（含私钥）
#
# 兼容性坑：OpenSSL 3.x 默认用 AES-256-CBC + PBKDF2 封装 p12，而 macOS 的
# `security import` 只认传统 RC2/3DES 算法，会误报
#   "SecKeychainItemImport: MAC verification failed during PKCS12 import (wrong password?)"
# —— 口令其实是对的，是算法不兼容。因此优先用 -legacy；不支持该选项的
# OpenSSL 1.x 本身就产出传统格式，直接走默认分支即可。
P12_LEGACY_FLAGS=()
if openssl pkcs12 -help 2>&1 | grep -q -- '-legacy'; then
  P12_LEGACY_FLAGS=(-legacy)
fi

openssl pkcs12 -export "${P12_LEGACY_FLAGS[@]}" \
  -inkey "$TMP/cert.key" -in "$TMP/cert.crt" \
  -name "$CN" -out "$TMP/cert.p12" -passout "pass:$P12_PASS" \
  || die "openssl 导出 p12 失败"

# ── 3) 导入独立 keychain 并放行 codesign ──────────────────────────────────
info "创建独立 keychain：$KEYCHAIN_NAME"
security create-keychain -p "$KEYCHAIN_PASS" "$KEYCHAIN_PATH" 2>/dev/null \
  || warn "keychain 已存在，继续复用"
security set-keychain-settings -lut 21600 "$KEYCHAIN_PATH"   # 6 小时无操作自动锁定
security unlock-keychain -p "$KEYCHAIN_PASS" "$KEYCHAIN_PATH"

info "导入证书 + 私钥到独立 keychain…"
security import "$TMP/cert.p12" -k "$KEYCHAIN_PATH" -P "$P12_PASS" \
  -T /usr/bin/codesign -T /usr/bin/security >/dev/null \
  || die "导入 p12 到 keychain 失败"

# 关键：放行 codesign 无需交互取用私钥，否则每次签名都弹授权框
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$KEYCHAIN_PASS" "$KEYCHAIN_PATH" >/dev/null 2>&1 \
  || warn "set-key-partition-list 未成功（可能仍需首次手动授权）"

# 把独立 keychain 加入用户搜索列表
EXISTING_KEYCHAINS="$(security list-keychains -d user | sed -e 's/^[[:space:]]*//' -e 's/"//g' | tr '\n' ' ')"
# shellcheck disable=SC2086
security list-keychains -d user -s $EXISTING_KEYCHAINS "$KEYCHAIN_PATH" >/dev/null 2>&1 || true

# 把证书设为「始终信任」（自签名证书需显式信任，codesign 才将其视为有效身份）
security add-trusted-cert -d -r trustRoot -k "$KEYCHAIN_PATH" "$TMP/cert.crt" >/dev/null 2>&1 \
  || warn "add-trusted-cert 未成功（可能需要管理员权限；签名通常仍可用）"

# ── 4) 导出 p12 与 base64 供 CI 使用 ─────────────────────────────────────
mkdir -p "$OUT_DIR"
cp "$TMP/cert.p12" "$OUT_DIR/cert.p12"
base64 < "$TMP/cert.p12" | tr -d '\n' > "$OUT_DIR/cert.p12.base64"

# ── 5) 校验并打印人工操作指引（不打印任何私钥内容） ──────────────────────────
info "校验签名身份："
if security find-identity -v -p codesigning "$KEYCHAIN_PATH" | grep -F "\"$CN\"" >/dev/null 2>&1; then
  ok "签名身份已安装且被识别：$CN"
else
  warn "未能在 keychain 中确认身份，请手动检查：security find-identity -v -p codesigning \"$KEYCHAIN_PATH\""
fi

cat <<EOF

──────────────────────────── 完成 · 请手动执行以下三步 ────────────────────────────

① 本机运行本脚本（已完成）。

② 把下面文件的内容，存成 GitHub Actions secret：

     secret 名：APPLE_SIGNING_CERT_P12_BASE64
     取 值 于 ：$OUT_DIR/cert.p12.base64   （整段 base64 文本，无换行）
     配对 secret（.p12 口令，若上面用了非空口令）：
                APPLE_SIGNING_CERT_P12_PASSWORD = $P12_PASS
     （如把 P12_PASS 设为空字符串导出，则 CI 该 secret 也留空。）

③ 把证书 CN 存成 GitHub Actions variable / secret：

     variable 名：APPLE_SIGNING_IDENTITY
     取     值 ：$CN

────────────────────────────────────────────────────────────────────────────────
安全提醒：
  · $OUT_DIR/ 内含私钥（cert.p12），请勿提交或外传；已在 .gitignore 忽略。
  · 这张证书一旦用于发布，务必长期保存 —— 更换证书会让钥匙串授权重新失效（回到本文开头的问题）。
EOF
