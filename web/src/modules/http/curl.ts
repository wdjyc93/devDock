import type {
  HTTPAuthConfig,
  HTTPBodyType,
  HTTPKeyValue,
  HTTPMethod,
  HTTPRequestOptions,
} from '@/types';

export interface ParsedCurlDraft {
  method: HTTPMethod;
  url: string;
  params: HTTPKeyValue[];
  headers: HTTPKeyValue[];
  auth: HTTPAuthConfig;
  body_type: HTTPBodyType;
  body: string;
  form_fields: HTTPKeyValue[];
  options: HTTPRequestOptions;
}

const VALID_METHODS = new Set<HTTPMethod>([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
]);

function tokenizeShell(raw: string): string[] {
  // Collapse backslash-newline continuations (both Unix and Windows)
  const normalized = raw.replace(/\\\r?\n/g, ' ').trim();
  const tokens: string[] = [];
  let cur = '';
  let inToken = false;
  let i = 0;

  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      if (inToken) {
        tokens.push(cur);
        cur = '';
        inToken = false;
      }
      i++;
      continue;
    }

    inToken = true;

    // $'...' ANSI-C quoting
    if (ch === '$' && normalized[i + 1] === "'") {
      i += 2;
      while (i < normalized.length && normalized[i] !== "'") {
        if (normalized[i] === '\\' && i + 1 < normalized.length) {
          const next = normalized[i + 1];
          if (next === 'n') cur += '\n';
          else if (next === 'r') cur += '\r';
          else if (next === 't') cur += '\t';
          else cur += next;
          i += 2;
        } else {
          cur += normalized[i++];
        }
      }
      i++; // closing '
      continue;
    }

    if (ch === "'") {
      i++;
      while (i < normalized.length && normalized[i] !== "'") {
        cur += normalized[i++];
      }
      i++; // closing '
      continue;
    }

    if (ch === '"') {
      i++;
      while (i < normalized.length && normalized[i] !== '"') {
        if (normalized[i] === '\\' && i + 1 < normalized.length) {
          const next = normalized[i + 1];
          if (next === '"' || next === '\\' || next === '$' || next === '`') {
            cur += next;
            i += 2;
            continue;
          }
          if (next === 'n') {
            cur += '\n';
            i += 2;
            continue;
          }
        }
        cur += normalized[i++];
      }
      i++; // closing "
      continue;
    }

    if (ch === '\\' && i + 1 < normalized.length) {
      cur += normalized[i + 1];
      i += 2;
      continue;
    }

    cur += ch;
    i++;
  }

  if (inToken) {
    tokens.push(cur);
  }
  return tokens;
}

function splitUrlAndParams(rawUrl: string): { baseUrl: string; params: HTTPKeyValue[] } {
  const qIdx = rawUrl.indexOf('?');
  if (qIdx < 0) return { baseUrl: rawUrl, params: [] };
  const baseUrl = rawUrl.slice(0, qIdx);
  const queryStr = rawUrl.slice(qIdx + 1);
  if (!queryStr) return { baseUrl, params: [] };
  const params: HTTPKeyValue[] = [];
  for (const part of queryStr.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const decode = (s: string) => {
      try {
        return decodeURIComponent(s.replace(/\+/g, ' '));
      } catch {
        return s;
      }
    };
    if (eq < 0) {
      params.push({ key: decode(part), value: '', enabled: true });
    } else {
      params.push({
        key: decode(part.slice(0, eq)),
        value: decode(part.slice(eq + 1)),
        enabled: true,
      });
    }
  }
  return { baseUrl, params };
}

export function parseCurlCommand(curlText: string): ParsedCurlDraft {
  const tokens = tokenizeShell(curlText);
  if (tokens.length === 0) {
    throw new Error('请输入有效的 cURL 命令');
  }

  let idx = 0;
  if (tokens[0].toLowerCase() === 'curl' || tokens[0].toLowerCase() === 'curl.exe') {
    idx = 1;
  }

  let explicitMethod: HTTPMethod | null = null;
  let rawUrl = '';
  const headers: HTTPKeyValue[] = [];
  let auth: HTTPAuthConfig = { type: 'none' };
  const dataChunks: string[] = [];
  const urlencodedFields: HTTPKeyValue[] = [];
  const formFields: HTTPKeyValue[] = [];
  const options: HTTPRequestOptions = { follow_redirects: true };
  let isGetFlag = false;

  const takeValue = (flag: string): string => {
    if (idx + 1 >= tokens.length) {
      throw new Error(`参数 ${flag} 缺少值`);
    }
    return tokens[++idx];
  };

  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (tok === '-X' || tok === '--request') {
      const m = takeValue(tok).toUpperCase() as HTTPMethod;
      if (VALID_METHODS.has(m)) explicitMethod = m;
    } else if (tok.startsWith('-X') && tok.length > 2) {
      const m = tok.slice(2).toUpperCase() as HTTPMethod;
      if (VALID_METHODS.has(m)) explicitMethod = m;
    } else if (tok === '--url') {
      rawUrl = takeValue(tok);
    } else if (tok === '-H' || tok === '--header') {
      const h = takeValue(tok);
      const colon = h.indexOf(':');
      if (colon > 0) {
        const key = h.slice(0, colon).trim();
        const val = h.slice(colon + 1).trim();
        if (key.toLowerCase() === 'authorization' && /^Bearer\s+/i.test(val)) {
          auth = { type: 'bearer', token: val.replace(/^Bearer\s+/i, '').trim() };
        } else {
          headers.push({ key, value: val, enabled: true });
        }
      }
    } else if (
      tok === '-d' ||
      tok === '--data' ||
      tok === '--data-raw' ||
      tok === '--data-binary' ||
      tok === '--data-ascii'
    ) {
      dataChunks.push(takeValue(tok));
    } else if (tok === '--data-urlencode') {
      const pair = takeValue(tok);
      const eq = pair.indexOf('=');
      if (eq >= 0) {
        urlencodedFields.push({ key: pair.slice(0, eq), value: pair.slice(eq + 1), enabled: true });
      } else {
        urlencodedFields.push({ key: pair, value: '', enabled: true });
      }
    } else if (tok === '-F' || tok === '--form' || tok === '--form-string') {
      const pair = takeValue(tok);
      const eq = pair.indexOf('=');
      if (eq >= 0) {
        formFields.push({ key: pair.slice(0, eq), value: pair.slice(eq + 1), enabled: true });
      }
    } else if (tok === '-u' || tok === '--user') {
      const creds = takeValue(tok);
      const colon = creds.indexOf(':');
      auth = {
        type: 'basic',
        username: colon >= 0 ? creds.slice(0, colon) : creds,
        password: colon >= 0 ? creds.slice(colon + 1) : '',
      };
    } else if (tok === '-b' || tok === '--cookie') {
      const cookieVal = takeValue(tok);
      headers.push({ key: 'Cookie', value: cookieVal, enabled: true });
    } else if (tok === '-A' || tok === '--user-agent') {
      headers.push({ key: 'User-Agent', value: takeValue(tok), enabled: true });
    } else if (tok === '-k' || tok === '--insecure') {
      options.skip_tls_verify = true;
    } else if (tok === '-L' || tok === '--location') {
      options.follow_redirects = true;
    } else if (tok === '-G' || tok === '--get') {
      isGetFlag = true;
    } else if (tok === '-I' || tok === '--head') {
      explicitMethod = 'HEAD';
    } else if (tok === '--max-time' || tok === '-m') {
      const sec = Number(takeValue(tok));
      if (Number.isFinite(sec) && sec > 0) {
        options.timeout_ms = Math.round(sec * 1000);
      }
    } else if (tok === '--compressed' || tok === '-s' || tok === '--silent' || tok === '-v' || tok === '--verbose' || tok === '-i') {
      // ignore benign curl flags
    } else if (tok.startsWith('-') && !tok.startsWith('http')) {
      // skip unknown flag with possible value only if it uses =
    } else if (!rawUrl) {
      rawUrl = tok;
    }
    idx++;
  }

  if (!rawUrl) {
    throw new Error('未能从 cURL 命令中识别到目标 URL');
  }

  const { baseUrl, params } = splitUrlAndParams(rawUrl);

  let body_type: HTTPBodyType = 'none';
  let body = '';
  let finalFormFields: HTTPKeyValue[] = [];

  if (formFields.length > 0) {
    body_type = 'multipart';
    finalFormFields = formFields;
  } else if (urlencodedFields.length > 0) {
    body_type = 'urlencoded';
    finalFormFields = urlencodedFields;
  } else if (dataChunks.length > 0) {
    const joined = dataChunks.join('&');
    const ctHeader = headers.find((h) => h.key.toLowerCase() === 'content-type')?.value.toLowerCase() || '';
    const trimmed = joined.trim();
    if (isGetFlag) {
      const extra = splitUrlAndParams('?' + joined).params;
      params.push(...extra);
    } else if (ctHeader.includes('x-www-form-urlencoded') && !trimmed.startsWith('{') && !trimmed.startsWith('[')) {
      body_type = 'urlencoded';
      finalFormFields = splitUrlAndParams('?' + joined).params;
    } else if (ctHeader.includes('json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
      body_type = 'json';
      try {
        body = JSON.stringify(JSON.parse(trimmed), null, 2);
      } catch {
        body = joined;
      }
    } else {
      body_type = 'raw';
      body = joined;
    }
  }

  let method: HTTPMethod = explicitMethod ?? 'GET';
  if (!explicitMethod && !isGetFlag && body_type !== 'none') {
    method = 'POST';
  }
  if (isGetFlag) {
    method = 'GET';
  }

  return {
    method,
    url: baseUrl,
    params,
    headers,
    auth,
    body_type,
    body,
    form_fields: finalFormFields,
    options,
  };
}

function shellEscapeSingle(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function substituteEnvVarsClient(input: string, vars: Record<string, string>): string {
  if (!input || !input.includes('{{')) return input;
  return input.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : match
  );
}

export function buildCurlCommand(
  draft: {
    method: HTTPMethod;
    url: string;
    params: HTTPKeyValue[];
    headers: HTTPKeyValue[];
    auth: HTTPAuthConfig;
    body_type: HTTPBodyType;
    body: string;
    form_fields: HTTPKeyValue[];
    options: HTTPRequestOptions;
  },
  envVars?: Record<string, string>
): string {
  const sub = (s: string) => (envVars ? substituteEnvVarsClient(s, envVars) : s);

  let fullUrl = sub(draft.url.trim());
  if (fullUrl && !fullUrl.includes('://')) {
    fullUrl = 'http://' + fullUrl;
  }

  const resolvedParams: Array<{ key: string; value: string }> = [];
  const replacedKeys = new Set<string>();
  for (const p of draft.params) {
    if (!p.enabled || !p.key.trim()) continue;
    const k = sub(p.key.trim());
    const v = sub(p.value);
    replacedKeys.add(k);
    resolvedParams.push({ key: k, value: v });
  }
  const apiKeyInQuery =
    draft.auth.type === 'apikey' && draft.auth.in === 'query' && draft.auth.key?.trim()
      ? { key: sub(draft.auth.key.trim()), value: sub(draft.auth.value || '') }
      : null;
  if (apiKeyInQuery) {
    replacedKeys.add(apiKeyInQuery.key);
  }

  if (resolvedParams.length > 0 || apiKeyInQuery) {
    const hashIdx = fullUrl.indexOf('#');
    const urlNoHash = hashIdx >= 0 ? fullUrl.slice(0, hashIdx) : fullUrl;
    const hashSuffix = hashIdx >= 0 ? fullUrl.slice(hashIdx) : '';
    const qIdx = urlNoHash.indexOf('?');
    const baseUrl = qIdx >= 0 ? urlNoHash.slice(0, qIdx) : urlNoHash;
    const existingQuery = qIdx >= 0 ? urlNoHash.slice(qIdx + 1) : '';

    const mergedParts: string[] = [];
    if (existingQuery) {
      for (const part of existingQuery.split('&')) {
        if (!part) continue;
        const eq = part.indexOf('=');
        const rawKey = eq >= 0 ? part.slice(0, eq) : part;
        let decodedKey = rawKey;
        try {
          decodedKey = decodeURIComponent(rawKey.replace(/\+/g, ' '));
        } catch {
          // keep raw key
        }
        if (!replacedKeys.has(decodedKey) && !replacedKeys.has(rawKey)) {
          mergedParts.push(part);
        }
      }
    }
    for (const p of resolvedParams) {
      mergedParts.push(`${encodeURIComponent(p.key)}=${encodeURIComponent(p.value)}`);
    }
    if (apiKeyInQuery) {
      mergedParts.push(
        `${encodeURIComponent(apiKeyInQuery.key)}=${encodeURIComponent(apiKeyInQuery.value)}`
      );
    }
    fullUrl =
      (mergedParts.length > 0 ? `${baseUrl}?${mergedParts.join('&')}` : baseUrl) + hashSuffix;
  }

  const lines: string[] = [`curl -X ${draft.method} ${shellEscapeSingle(fullUrl || 'http://localhost')}`];

  const headerMap = new Set<string>();
  for (const h of draft.headers) {
    if (!h.enabled || !h.key.trim()) continue;
    const k = sub(h.key.trim());
    const v = sub(h.value);
    headerMap.add(k.toLowerCase());
    lines.push(`  -H ${shellEscapeSingle(`${k}: ${v}`)}`);
  }

  if (!headerMap.has('authorization')) {
    if (draft.auth.type === 'bearer' && draft.auth.token?.trim()) {
      lines.push(`  -H ${shellEscapeSingle(`Authorization: Bearer ${sub(draft.auth.token.trim())}`)}`);
    } else if (draft.auth.type === 'basic' && (draft.auth.username || draft.auth.password)) {
      lines.push(`  -u ${shellEscapeSingle(`${sub(draft.auth.username || '')}:${sub(draft.auth.password || '')}`)}`);
    }
  }
  if (draft.auth.type === 'apikey' && draft.auth.in !== 'query' && draft.auth.key?.trim()) {
    lines.push(`  -H ${shellEscapeSingle(`${sub(draft.auth.key.trim())}: ${sub(draft.auth.value || '')}`)}`);
  }

  if (draft.method !== 'GET' && draft.method !== 'HEAD') {
    if (draft.body_type === 'json') {
      if (!headerMap.has('content-type')) {
        lines.push(`  -H 'Content-Type: application/json'`);
      }
      if (draft.body.trim()) {
        lines.push(`  -d ${shellEscapeSingle(sub(draft.body))}`);
      }
    } else if (draft.body_type === 'raw' && draft.body) {
      lines.push(`  -d ${shellEscapeSingle(sub(draft.body))}`);
    } else if (draft.body_type === 'urlencoded') {
      for (const f of draft.form_fields) {
        if (!f.enabled || !f.key.trim()) continue;
        lines.push(`  --data-urlencode ${shellEscapeSingle(`${sub(f.key.trim())}=${sub(f.value)}`)}`);
      }
    } else if (draft.body_type === 'multipart') {
      for (const f of draft.form_fields) {
        if (!f.enabled || !f.key.trim()) continue;
        lines.push(`  -F ${shellEscapeSingle(`${sub(f.key.trim())}=${sub(f.value)}`)}`);
      }
    }
  }

  if (draft.options.skip_tls_verify) {
    lines.push('  -k');
  }
  if (draft.options.follow_redirects !== false) {
    lines.push('  -L');
  }

  return lines.join(' \\\n');
}
