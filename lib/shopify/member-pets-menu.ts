import { PET_ROUTE } from '../customers/member-pets';
import targets from '../../config/deployment-targets.json';

type MenuItem = {
  id: string;
  type: string;
  title: string;
  resourceId: string | null;
  url: string | null;
  tags: string[];
  items: { id: string }[];
};
type AccountMenu = {
  id: string;
  handle: string;
  title: string;
  items: MenuItem[];
};

export const memberPetsUrl = new URL(PET_ROUTE, targets.production.origin).href;

// Pure dry run only. The caller must fetch the complete, current menu before any release.
// Reject unreviewed shapes instead of accidentally overwriting a newly added or nested item.
export function planMemberPetsMenu(menu: AccountMenu) {
  if (menu.handle !== 'customer-account-main-menu' || !menu.id || !menu.title ||
    menu.items.some(item => !item.id || item.items.length)) throw new Error('請先核對會員選單與子選單');
  const label = '我的毛孩';
  const existing = menu.items.filter(item => item.title === label || item.url === memberPetsUrl);
  if (existing.length === 1 && existing[0].url === memberPetsUrl &&
      existing[0].title === label && existing[0].type === 'HTTP') return null;
  const paths = ['orders', 'profile'];
  if (existing.length || menu.items.length !== 2 || !paths.every(path => menu.items.some(
    item => item.type === 'CUSTOMER_ACCOUNT_PAGE' && item.resourceId &&
      item.url === 'https://account.furmosa.com/' + path,
  ))) throw new Error('會員選單有異動，請先重新確認');
  return {
    id: menu.id, title: menu.title,
    items: [
      ...menu.items.map(({ id, type, resourceId, title, tags }) => ({ id, type, resourceId, title, tags })),
      { title: label, type: 'HTTP', url: memberPetsUrl },
    ],
  };
}
