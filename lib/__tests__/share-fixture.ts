// Reviewed synthetic cards for the offline UI only. Never fetch the generated URLs.
import { approvedShare, reviewDigest } from '../partners/catalog.ts'
import { replayProducts } from '../partners/product-review.ts'

const tenant = 'demo'
const target = { tenant, id: 'chicken' }
const grant = { tenant, scope: 'submit', subject: 'vendor', expiresAt: 100 } as const
const draft = { path: '/products/chicken', title: '豪大大雞霸', priceTwd: 165, imageDigest: 'a'.repeat(64) }
const submit = { ...target, action: 'submit', at: 1, grant, draft, expected: null } as const
const expected = replayProducts([submit], 1).history[0].digest
const products = replayProducts([submit,
  { ...target, action: 'approve', at: 2, expected, grant: { ...grant, scope: 'review', subject: 'editor' } },
  { ...target, action: 'display', at: 3, expected, grant: { ...grant, scope: 'curate', subject: 'owner' } },
], 3)
const story = { tenant, id: 'senior', kind: 'officialArticle', revision: 1, submitter: 'writer',
  path: '/blogs/pet/senior', content: JSON.stringify({ title: '陪老狗散步，今天讓牠選路',
    body: '以前牠拉著我跑，現在我們在巷口的樹下，慢慢聞完每一片葉子。' }) } as const
const digest = reviewDigest(story)
export const article = { ...story, approval: { digest, reviewer: 'editor', at: 2 },
  publication: { digest, publisher: 'owner', at: 3 } }
export const catalog = { owner: 'owner', records: [...products.records, article],
  invites: Array.from({ length: 30 }, (_, i) => ({
    member: 'member-' + i, code: i === 0 ? 'DEMO26' : 'PARTNER' + i, from: 0, until: null,
  })) }
export const member = catalog.invites[0].member
export const demoLinks = catalog.records.map(record =>
  approvedShare(catalog, record, member, 4).url?.replace('furmosa.com','furmosa.invalid'))
