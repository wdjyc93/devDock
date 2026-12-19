export interface DevToolMeta {
  id: string;
  name: string;
  category: '格式化与类型' | '编解码与安全' | '时间与转换' | '调试与对比';
  description: string;
}

export const DEVTOOLS_CATALOG: DevToolMeta[] = [
  {
    id: 'json',
    name: 'JSON 格式化 & 类型生成',
    category: '格式化与类型',
    description: '格式化、压缩、转义 JSON，并一键生成 TypeScript Interface 或 Go Struct',
  },
  {
    id: 'jwt',
    name: 'JWT 令牌解析',
    category: '编解码与安全',
    description: '离线解码 Header / Payload，自动校验过期时间与签发时间',
  },
  {
    id: 'timestamp',
    name: '时间戳 / 日期转换',
    category: '时间与转换',
    description: 'Unix 秒/毫秒时间戳与本地时间、UTC、ISO-8601 双向转换',
  },
  {
    id: 'diff',
    name: '文本 Diff 对比',
    category: '调试与对比',
    description: '双栏逐行对比两段配置、JSON 或 SQL 的增删差异',
  },
  {
    id: 'base64',
    name: 'Base64 / URL / Unicode',
    category: '编解码与安全',
    description: 'UTF-8 安全的 Base64、URL Query 与 Unicode 转义双向编解码',
  },
  {
    id: 'hash',
    name: '哈希摘要 (SHA-256/512)',
    category: '编解码与安全',
    description: '使用原生 WebCrypto 离线计算 SHA-1 / SHA-256 / SHA-384 / SHA-512',
  },
  {
    id: 'uuid',
    name: 'UUID / 随机密钥生成',
    category: '编解码与安全',
    description: '批量生成 UUID v4 与加密安全随机 Hex / Base64 Token',
  },
  {
    id: 'cron',
    name: 'Cron 表达式解析',
    category: '时间与转换',
    description: '将标准 5 段 Cron 表达式解析为可读中文调度说明与常用模板',
  },
  {
    id: 'regex',
    name: '正则表达式测试器',
    category: '调试与对比',
    description: '实时匹配高亮、捕获组提取与常用开发者正则模板',
  },
  {
    id: 'sqlfmt',
    name: 'SQL 语句美化',
    category: '格式化与类型',
    description: '快速整理压缩 SQL 的关键字换行与缩进结构',
  },
  {
    id: 'urlparse',
    name: 'URL 参数拆解器',
    category: '调试与对比',
    description: '拆分 Protocol / Host / Path / Query KV，支持实时修改并重组 URL',
  },
  {
    id: 'radix',
    name: '进制与存储单位换算',
    category: '时间与转换',
    description: '2/8/10/16 进制即时互转，以及 Byte/KB/MB/GB 容量换算',
  },
];
