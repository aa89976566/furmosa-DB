import { z } from 'zod';
import { PET_SPECIES_CODES, PET_SPECIES_OPTIONS, type PetSpeciesCode } from './pet-fields';

export const PET_LIMIT = 12;
export const ACCOUNT_PETS = '/liff/member-pets';
export const PET_LOGIN = ACCOUNT_PETS + '/login';
export const PET_LINK = '/liff/refill?view=pet-link';
export const PET_ROUTE = '/liff/refill?view=pets';
export const PET_PHOTO_PREFIX = 'data:image/jpeg;base64,';

export function taipeiDay(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);
}

function validBirthday(day: string) {
  if (!day) return true;
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || day < '1800-01-01' || day > taipeiDay()) return false;
  const date = new Date(day + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

export function ageLabel(day: string, today = taipeiDay()): string {
  if (!day || day > today) return '';
  const [year, month, date] = day.split('-').map(Number);
  const [ty, tm, td] = today.split('-').map(Number);
  const months = (ty - year) * 12 + tm - month - Number(td < date);
  if (months < 1) return '未滿 1 個月';
  if (months < 12) return months + ' 個月';
  return Math.floor(months / 12) + ' 歲' + (months % 12 ? ' ' + months % 12 + ' 個月' : '');
}

const clean = (length: number) => z.string().trim().max(length, '欄位文字太長').refine(
  value => !/[\u0000-\u001f\u007f]/.test(value), '請移除特殊控制字元',
);
export const petSchema = z.object({
  name: clean(80).refine(Boolean, '請填寫毛孩名字'),
  species: z.string().refine(value => !value || PET_SPECIES_CODES.includes(value as PetSpeciesCode), '請選擇毛孩種類'),
  other: clean(50),
  breed: clean(80),
  birthday: z.string().refine(validBirthday, '請確認生日，不能晚於今天'),
  weight: z.string().trim().refine(value => !value ||
    (/^\d{1,3}(\.\d{1,3})?$/.test(value) && Number(value) > 0), '體重請填 0.001 到 999.999 公斤'),
  allergies: clean(250),
  photo: z.string().max(110000, '照片太大，請重新選擇').refine(value =>
    !value || (value.startsWith(PET_PHOTO_PREFIX) && /^[a-zA-Z0-9+/]+={0,2}$/.test(value.slice(PET_PHOTO_PREFIX.length))),
    '請選擇有效照片'),
}).strict().refine(data => data.species !== 'other' || !!data.other, '請填寫毛孩種類')
  .transform(data => ({ ...data, other: data.species === 'other' ? data.other : '',
    weight: data.weight ? String(Number(data.weight)) : '' }));

export type PetData = z.infer<typeof petSchema>;
export const emptyPet: PetData = {
  name: '', species: '', other: '', breed: '', birthday: '', weight: '', allergies: '', photo: '',
};
export type MemberPet = PetData & { id: string; estimatedAge: number | null };
export type PetList = { linked?: boolean; version: string; pets: MemberPet[] };
export const petCommand = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }).strict(),
  z.object({
    action: z.literal('save'), id: z.union([z.string().uuid(), z.literal('primary')]).nullable(),
    version: z.string().min(1).max(100), pet: petSchema,
    estimatedAge: z.number().int().min(0).max(200).nullable().optional(),
  }).strict(),
]).refine(c => c.action !== 'save' || !c.pet.birthday || c.estimatedAge == null,
  '生日和約略年齡請擇一填寫');
export type PetCommand = z.infer<typeof petCommand>;

// Display names are never keys for saving or binding.
export function petChoiceLabel(pet: MemberPet, pets: MemberPet[]) {
  const name = pet.name.trim() || '還沒取名';
  const namesakes = pets.filter(p => (p.name.trim() || '還沒取名') === name);
  if (namesakes.length < 2) return name;
  const kind = (p: MemberPet) => p.species === 'other' && p.other ? p.other :
    PET_SPECIES_OPTIONS.find(option => option.code === p.species)?.label ?? p.species;
  const label = kind(pet);
  const same = namesakes.filter(p => kind(p) === label);
  const position = same.findIndex(p => p.id === pet.id) + 1;
  return [name, label, same.length > 1 ? String(position) : ''].filter(Boolean).join('・');
}
