import crypto from 'node:crypto';

function encodeLength(len: number): Buffer {
  if (len < 0x80) {
    return Buffer.from([len]);
  }
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

export function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), encodeLength(content.length), content]);
}

export function derSeq(...items: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

export function derSet(...items: Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items));
}

export function derInt(value: number | Buffer): Buffer {
  let buf = typeof value === 'number' ? intToMinBuf(value) : Buffer.from(value);
  if (buf.length === 0) buf = Buffer.from([0]);
  if (buf[0] & 0x80) {
    buf = Buffer.concat([Buffer.from([0x00]), buf]);
  }
  return derTag(0x02, buf);
}

function intToMinBuf(n: number): Buffer {
  if (n === 0) return Buffer.from([0]);
  const out: number[] = [];
  let cur = n;
  while (cur > 0) {
    out.unshift(cur & 0xff);
    cur = Math.floor(cur / 256);
  }
  return Buffer.from(out);
}

export function derBitString(buf: Buffer): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([0x00]), buf]));
}

export function derOctetString(buf: Buffer): Buffer {
  return derTag(0x04, buf);
}

export function derNull(): Buffer {
  return Buffer.from([0x05, 0x00]);
}

export function derOid(oid: string): Buffer {
  const parts = oid.split('.').map(Number);
  const out: number[] = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let val = parts[i];
    if (val < 128) {
      out.push(val);
    } else {
      const stack: number[] = [];
      while (val > 0) {
        stack.unshift(val & 0x7f);
        val >>= 7;
      }
      for (let j = 0; j < stack.length - 1; j++) {
        out.push(stack[j] | 0x80);
      }
      out.push(stack[stack.length - 1]);
    }
  }
  return derTag(0x06, Buffer.from(out));
}

export function derUtf8(str: string): Buffer {
  return derTag(0x0c, Buffer.from(str, 'utf8'));
}

export function derGeneralizedTime(date: Date): Buffer {
  const pad = (n: number) => String(n).padStart(2, '0');
  const text =
    `${date.getUTCFullYear()}` +
    `${pad(date.getUTCMonth() + 1)}` +
    `${pad(date.getUTCDate())}` +
    `${pad(date.getUTCHours())}` +
    `${pad(date.getUTCMinutes())}` +
    `${pad(date.getUTCSeconds())}Z`;
  return derTag(0x18, Buffer.from(text, 'ascii'));
}

export function derExplicit(tagNum: number, content: Buffer): Buffer {
  return derTag(0xa0 | tagNum, content);
}

export function derContextPrimitive(tagNum: number, content: Buffer): Buffer {
  return derTag(0x80 | tagNum, content);
}

const OID_CN = '2.5.4.3';
const OID_ECDSA_SHA256 = '1.2.840.10045.4.3.2';
const OID_EXT_REQ = '1.2.840.113549.1.9.14';
const OID_SAN = '2.5.29.17';
const OID_BASIC_CONSTRAINTS = '2.5.29.19';

function buildSanExtension(domains: string[]): Buffer {
  const generalNames = domains.map((d) => derContextPrimitive(2, Buffer.from(d, 'ascii')));
  const sanValue = derOctetString(derSeq(...generalNames));
  return derSeq(derOid(OID_SAN), sanValue);
}

function buildSubject(commonName: string): Buffer {
  return derSeq(derSet(derSeq(derOid(OID_CN), derUtf8(commonName))));
}

function toPem(label: string, der: Buffer): string {
  const b64 = der.toString('base64');
  const lines = b64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

export function createCsrDer(
  domains: string[],
  privateKey: crypto.KeyObject,
  publicKey: crypto.KeyObject
): Buffer {
  if (domains.length === 0) {
    throw new Error('At least one domain is required for CSR generation.');
  }
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const extensions = derSeq(buildSanExtension(domains));
  const extReqAttr = derSeq(derOid(OID_EXT_REQ), derSet(extensions));
  const attributes = derExplicit(0, extReqAttr);

  const certReqInfo = derSeq(
    derInt(0),
    buildSubject(domains[0]),
    spki,
    attributes
  );

  const signer = crypto.createSign('SHA256');
  signer.update(certReqInfo);
  signer.end();
  const signature = signer.sign(privateKey);

  const sigAlg = derSeq(derOid(OID_ECDSA_SHA256));
  return derSeq(certReqInfo, sigAlg, derBitString(signature));
}

export function createSelfSignedCert(domains: string[], validDays = 365): {
  keyPem: string;
  certPem: string;
} {
  if (domains.length === 0) {
    throw new Error('At least one domain is required for certificate generation.');
  }
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });

  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const serial = crypto.randomBytes(12);
  serial[0] &= 0x7f;

  const now = new Date();
  const notBefore = new Date(now.getTime() - 60_000);
  const notAfter = new Date(now.getTime() + validDays * 86_400_000);

  const validity = derSeq(
    derGeneralizedTime(notBefore),
    derGeneralizedTime(notAfter)
  );

  const basicConstraints = derSeq(
    derOid(OID_BASIC_CONSTRAINTS),
    derTag(0x01, Buffer.from([0xff])),
    derOctetString(derSeq())
  );

  const extensions = derExplicit(3, derSeq(basicConstraints, buildSanExtension(domains)));
  const sigAlg = derSeq(derOid(OID_ECDSA_SHA256));
  const subject = buildSubject(domains[0]);

  const tbs = derSeq(
    derExplicit(0, derInt(2)), // v3
    derInt(serial),
    sigAlg,
    subject,
    validity,
    subject,
    spki,
    extensions
  );

  const signer = crypto.createSign('SHA256');
  signer.update(tbs);
  signer.end();
  const signature = signer.sign(privateKey);

  const certDer = derSeq(tbs, sigAlg, derBitString(signature));
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  const certPem = toPem('CERTIFICATE', certDer);
  return { keyPem, certPem };
}
