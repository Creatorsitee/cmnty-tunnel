import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

let cachedBundle: string | null = null;

async function getBaseCliBundle(): Promise<string> {
  if (cachedBundle) return cachedBundle;

  const prebuiltPath = path.resolve(process.cwd(), 'dist/cmntytunnel.cjs');
  if (fs.existsSync(prebuiltPath)) {
    cachedBundle = fs.readFileSync(prebuiltPath, 'utf8');
    return cachedBundle;
  }

  const entryPath = path.resolve(process.cwd(), 'cli/cmntytunnel.ts');
  const result = await build({
    entryPoints: [entryPath],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    write: false,
    minify: true,
    legalComments: 'none',
  });

  const output = result.outputFiles?.[0]?.text;
  if (!output) {
    throw new Error('Failed to build standalone Cmnty Tunnel CLI bundle.');
  }
  cachedBundle = output;
  return cachedBundle;
}

export async function getStandaloneCliBundle(defaultWsUrl?: string): Promise<string> {
  const base = await getBaseCliBundle();
  if (!defaultWsUrl) return base;

  const envLine = `process.env.CMNTY_TUNNEL_EDGE_URL=process.env.CMNTY_TUNNEL_EDGE_URL||process.env.TUNNEL_EDGE_URL||${JSON.stringify(defaultWsUrl)};\n`;
  if (base.startsWith('#!')) {
    const nl = base.indexOf('\n');
    const shebang = nl >= 0 ? base.slice(0, nl + 1) : '#!/usr/bin/env node\n';
    const body = nl >= 0 ? base.slice(nl + 1) : base;
    return `${shebang}${envLine}${body}`;
  }
  return `#!/usr/bin/env node\n${envLine}${base}`;
}

export function buildInstallScript(baseHttpUrl: string, defaultWsUrl: string): string {
  return `#!/usr/bin/env bash
set -euo pipefail

EDGE_BASE="${baseHttpUrl}"
DEFAULT_WS="${defaultWsUrl}"
BIN_DIR="/usr/local/bin"
LIB_DIR="/usr/local/lib/cmntytunnel"
NODE_HOME="/usr/local/lib/cmntytunnel-node"

if [ "$(id -u)" -ne 0 ]; then
  BIN_DIR="$HOME/.local/bin"
  LIB_DIR="$HOME/.local/lib/cmntytunnel"
  NODE_HOME="$HOME/.local/lib/cmntytunnel-node"
  mkdir -p "$BIN_DIR"
fi

TARGET_BIN_CMNTY="$BIN_DIR/cmnty"
TARGET_BIN_FULL="$BIN_DIR/cmntytunnel"
CLI_FILE="$LIB_DIR/cmntytunnel.cjs"
mkdir -p "$LIB_DIR" "$(dirname "$NODE_HOME")"

NEED_NODE=1
NODE_BIN=""
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)"
  if [ "$NODE_MAJOR" -ge 20 ] 2>/dev/null; then
    NEED_NODE=0
    NODE_BIN="$(command -v node)"
  fi
fi

if [ "$NEED_NODE" -eq 1 ]; then
  ARCH="$(uname -m)"
  case "$ARCH" in
    x86_64|amd64) NODE_ARCH="x64" ;;
    aarch64|arm64) NODE_ARCH="arm64" ;;
    *)
      echo "Unsupported CPU architecture: $ARCH" >&2
      exit 1
      ;;
  esac

  NODE_VER="v22.14.0"
  TAR_NAME="node-\${NODE_VER}-linux-\${NODE_ARCH}.tar.gz"
  NODE_URL="https://nodejs.org/dist/\${NODE_VER}/\${TAR_NAME}"

  echo "[Cmnty Tunnel] Installing Node.js \${NODE_VER} (\${NODE_ARCH}) into \${NODE_HOME}..."
  TMP_TAR="$(mktemp)"
  curl -fsSL "$NODE_URL" -o "$TMP_TAR"
  rm -rf "$NODE_HOME"
  mkdir -p "$NODE_HOME"
  tar -xzf "$TMP_TAR" -C "$NODE_HOME" --strip-components=1
  rm -f "$TMP_TAR"
  NODE_BIN="$NODE_HOME/bin/node"
fi

echo "[Cmnty Tunnel] Downloading cmnty CLI from $EDGE_BASE..."
curl -fsSL "\${EDGE_BASE}/_tunnel/cmntytunnel.cjs" -o "$CLI_FILE"
chmod 644 "$CLI_FILE"

cat > "$TARGET_BIN_CMNTY" <<EOF
#!/usr/bin/env bash
export CMNTY_TUNNEL_EDGE_URL="$DEFAULT_WS"
exec "$NODE_BIN" "$CLI_FILE" "\\$@"
EOF
chmod +x "$TARGET_BIN_CMNTY"

cp "$TARGET_BIN_CMNTY" "$TARGET_BIN_FULL"
chmod +x "$TARGET_BIN_FULL"

echo ""
echo "Cmnty Tunnel CLI installed at: $TARGET_BIN_CMNTY"
echo ""
echo "Usage:"
echo "  cmnty tunnel --url http://localhost:8080"
echo "  cmnty stop <id|pid|nama|all>"
echo "  cmnty start <id|pid|nama|all>"
echo "  cmnty list | cmnty logs [id|pid|nama]"
echo ""
`;
}
