const dns = require("node:dns").promises;
const net = require("node:net");

/**
 * Descarga del resultado que devuelve un proveedor de IA (imagen o video).
 *
 * POR QUÉ EXISTE
 *
 * El servicio de imagen ya tenía esta guarda escrita dentro de sí mismo:
 * comprobación de dirección privada, `https` obligatorio, `redirect: "error"`
 * (seguir una redirección convertiría una respuesta comprometida del proveedor
 * en un SSRF) y tope de bytes leído en streaming. El video no tenía nada de
 * esto: guardaba la URL del proveedor tal cual, así que si caducaba la pieza se
 * perdía y el servidor nunca tocaba los bytes.
 *
 * Copiar la guarda habría dejado dos versiones de la misma política, y la
 * segunda siempre es la que se olvida de actualizar. Por eso vive aquí, se
 * usa desde los dos servicios y el de imagen reexporta estas funciones con sus
 * nombres históricos (`assertSafeProviderUrl` es API pública y está probada).
 */

function parseIpv6Groups(raw) {
  const withoutZone = String(raw || "").split("%")[0].toLowerCase();
  if (!withoutZone) return null;

  const parts = withoutZone.split("::");
  if (parts.length > 2) return null;

  const expandHalf = (half) => {
    if (!half) return [];
    const tokens = half.split(":");
    const groups = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token.includes(".")) {
        if (i !== tokens.length - 1 || net.isIP(token) !== 4) return null;
        const octets = token.split(".").map(Number);
        groups.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        groups.push(Number.parseInt(token, 16));
      }
    }
    return groups;
  };

  const left = expandHalf(parts[0]);
  if (!left) return null;

  if (parts.length === 1) {
    return left.length === 8 ? left : null;
  }

  const right = expandHalf(parts[1]);
  if (!right) return null;

  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [...left, ...new Array(missing).fill(0), ...right];
}

function ipv4FromGroups(high, low) {
  return `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`;
}

function isPrivateAddress(address) {
  const cleaned = String(address || "").trim().replace(/^\[|\]$/g, "");
  const withoutZone = cleaned.split("%")[0];
  const version = net.isIP(withoutZone);
  if (version === 4) {
    const octets = withoutZone.split(".").map(Number);
    const [a, b, c] = octets;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 0 && c === 0) ||
      (a === 192 && b === 0 && c === 2) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113) ||
      a >= 224
    );
  }

  if (version === 6) {
    const groups = parseIpv6Groups(withoutZone);
    if (!groups) return true;

    const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
    const allZeroPrefix5 = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;

    // ::/128 (unspecified), ::1/128 (loopback) y ::/96 (IPv4-compatible legado)
    if (allZeroPrefix5 && g5 === 0) return true;
    // ::ffff:0:0/96 (IPv4-mapped en forma decimal o hexadecimal)
    if (allZeroPrefix5 && g5 === 0xffff) {
      return isPrivateAddress(ipv4FromGroups(g6, g7));
    }
    // ::ffff:0:0:0/96 (IPv4-translated)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
      return isPrivateAddress(ipv4FromGroups(g6, g7));
    }
    // 64:ff9b::/96 y 64:ff9b:1::/48 (NAT64)
    if (g0 === 0x0064 && g1 === 0xff9b && ((g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) || g2 === 1)) {
      return true;
    }
    // 100::/64 (discard-only)
    if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;
    // 2001::/32 (Teredo), 2001:2::/48 (benchmark), 2001:10::/28 y 2001:20::/28 (ORCHID), 2001:db8::/32 (docs)
    if (
      g0 === 0x2001 &&
      (g1 === 0 || (g1 === 2 && g2 === 0) || (g1 & 0xfff0) === 0x0010 || (g1 & 0xfff0) === 0x0020 || g1 === 0x0db8)
    ) {
      return true;
    }
    // 2002::/16 (6to4, embebe IPv4)
    if (g0 === 0x2002) return true;
    // fc00::/7 (ULA)
    if ((g0 & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (link-local) y fec0::/10 (site-local legado)
    if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true;
    // ff00::/8 (multicast)
    if ((g0 & 0xff00) === 0xff00) return true;

    return false;
  }

  return true;
}

/**
 * Lanza `codes.invalid` si la URL no es un destino https público.
 *
 * Los códigos son parámetro obligatorio a propósito: cada capacidad tiene sus
 * propios códigos traducidos en `middleware/aiError` y este módulo no debe
 * inventar ninguno — un código sin entrada en esa tabla llega al cliente como
 * 502 genérico, que es justo lo que `ai-proveedor-503.contract.test` vigila.
 */
async function assertSafeProviderUrl(parsed, codes, { lookup = dns.lookup } = {}) {
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    (parsed.port && parsed.port !== "443")
  ) {
    throw new Error(codes.invalid);
  }

  const rawHostname = parsed.hostname.replace(/\.$/, "").toLowerCase();
  const hostname = rawHostname.startsWith("[") && rawHostname.endsWith("]")
    ? rawHostname.slice(1, -1)
    : rawHostname;
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    throw new Error(codes.invalid);
  }

  if (net.isIP(hostname.split("%")[0])) {
    if (isPrivateAddress(hostname)) throw new Error(codes.invalid);
    return;
  }

  let addresses;
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new Error(codes.unavailable);
  }

  if (!addresses.length || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new Error(codes.invalid);
  }
}

async function readBodyWithLimit(response, { maxBytes, codes }) {
  if (!response.body || typeof response.body.getReader !== "function") {
    throw new Error(codes.unavailable);
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value?.byteLength || 0;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(codes.tooLarge);
      }
      if (value?.byteLength) chunks.push(Buffer.from(value));
    }
  } catch (error) {
    if (error?.message === codes.tooLarge) throw error;
    throw new Error(codes.unavailable);
  }

  return Buffer.concat(chunks, total);
}

/**
 * Descarga un resultado del proveedor con todas las guardas.
 *
 * Devuelve el buffer; la validación del formato (firma del archivo) es cosa de
 * cada capacidad, que es quien sabe qué mimetypes acepta.
 */
async function fetchProviderResult(
  url,
  {
    maxBytes,
    timeoutMs,
    validate,
    codes,
    fetchImpl = fetch,
    // Inyectable para pruebas: la política es "resuelve y comprueba que
    // ninguna dirección sea privada"; resolver de verdad en un test lo hace
    // depender del DNS del entorno.
    lookup
  }
) {
  const { invalid } = codes;

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(invalid);
  }

  await assertSafeProviderUrl(parsed, codes, { lookup });

  let response;
  try {
    response = await fetchImpl(parsed, {
      signal: AbortSignal.timeout(timeoutMs),
      // Las URLs del proveedor deben ser finales. Seguir redirecciones dejaría
      // que una respuesta comprometida convirtiera esto en un SSRF.
      redirect: "error"
    });
  } catch (error) {
    if (
      error?.name === "TimeoutError" ||
      error?.name === "AbortError" ||
      error?.code === "ETIMEDOUT"
    ) {
      throw new Error(codes.timeout);
    }
    throw new Error(codes.unavailable);
  }

  if (!response.ok) throw new Error(codes.unavailable);

  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error(codes.tooLarge);
  }

  const buffer = await readBodyWithLimit(response, { maxBytes, codes });
  return validate ? validate(buffer) : buffer;
}

module.exports = {
  isPrivateAddress,
  assertSafeProviderUrl,
  readBodyWithLimit,
  fetchProviderResult
};
