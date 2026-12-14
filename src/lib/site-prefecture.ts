const prefecturePrefix = /^(北海道|青森県|岩手県|宮城県|秋田県|山形県|福島県|茨城県|栃木県|群馬県|埼玉県|千葉県|東京都|神奈川県|新潟県|富山県|石川県|福井県|山梨県|長野県|岐阜県|静岡県|愛知県|三重県|滋賀県|京都府|大阪府|兵庫県|奈良県|和歌山県|鳥取県|島根県|岡山県|広島県|山口県|徳島県|香川県|愛媛県|高知県|福岡県|佐賀県|長崎県|熊本県|大分県|宮崎県|鹿児島県|沖縄県)/

export function prefectureFromAddress(address: string | null | undefined): string | null {
  const normalized = address?.normalize('NFKC').trim().replace(/^〒?\s*\d{3}[-‐‑−]?\d{4}\s*/, '')
  return normalized?.match(prefecturePrefix)?.[0] ?? null
}

export function sitePrefecture(prefecture: string | null | undefined, address: string | null | undefined): string | null {
  return prefecture?.trim() || prefectureFromAddress(address)
}

export function changeSiteAddress<T extends { site_address: string; site_prefecture: string }>(form: T, address: string): T {
  return { ...form, site_address: address, site_prefecture: prefectureFromAddress(address) ?? form.site_prefecture }
}
