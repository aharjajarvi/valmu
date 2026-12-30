// Free-text attendees and the location of a meeting end to end (task T-066 C1, C2, C3, C4, C7, C9; spec
// UC5, UC13, § 6 Meeting, `D-100`, `D-101`).
import type { Page } from '@playwright/test';
import { MeetingDetailResponse, SeriesDetailResponse, SeriesListResponse, WorkspaceListResponse } from '@valmu/schema';
import { type IsolatedInstance, SEED_MEETINGS, SEED_PEOPLE, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { appReady, audit, lateAnswers, MESSAGES, openApp, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;

async function seeded(instance: IsolatedInstance) {
  const get = async (path: string): Promise<unknown> => (await instance.api(path)).json();
  const w = WorkspaceListResponse.parse(await get('/api/workspaces')).workspaces.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  const base = `/api/w/${w}/meetings`;
  const seriesId = SeriesListResponse.parse(await get(`${base}/series`)).series.find((x) => x.name === SEED_MEETINGS.series)?.id;
  if (!seriesId) throw new Error('seed: series');
  // Newest first; the second one has no free-text attendee and no location.
  const [newest, plain] = SeriesDetailResponse.parse(await get(`${base}/series/${seriesId}`)).meetings;
  if (!newest || !plain) throw new Error('seed: meetings');
  return { seriesId, newest: newest.id, plain: plain.id, meeting: async (id: string) => MeetingDetailResponse.parse(await get(`${base}/meetings/${id}`)).meeting };
}

async function open(page: Page, instance: IsolatedInstance, path: string): Promise<void> {
  await openApp(page, instance, path);
  await setLanguage(page, 'en');
}

const guests = (page: Page) => page.getByTestId('meeting-attendees-guest');
const picker = (page: Page) => page.getByTestId('meeting-attendees-picker');

test('T-066 C1, C2, T2: a typed name is added and removed with the keyboard and the mouse, is there after a reload, and is in no person picker', async ({ page, instance }) => {
  const s = await seeded(instance);
  await open(page, instance, `/meetings/${s.plain}`);
  await expect(page.getByTestId('meeting-attendees-person')).toHaveCount(2);

  // Keyboard, no match in People: Enter adds the typed name.
  await picker(page).focus();
  await page.keyboard.type('Vieras Virtanen');
  await expect(page.getByTestId('meeting-attendees-picker-free-text')).toHaveText(en['meeting.guest.add'].replace('{name}', 'Vieras Virtanen'));
  await page.keyboard.press('Enter');
  await expect(guests(page)).toHaveText([/Vieras Virtanen/]);
  // T2: part of the name of a person. The person is the first option; the arrow key reaches the typed text.
  const part = SEED_PEOPLE.supplierContact.split(' ')[0] ?? '';
  await page.keyboard.type(part);
  await expect(page.getByTestId('meeting-attendees-picker-option').first()).toContainText(SEED_PEOPLE.supplierContact);
  await expect(page.getByTestId('meeting-attendees-picker-option').first()).toHaveAttribute('data-active', 'true');
  await page.keyboard.press('ArrowUp');
  await expect(page.getByTestId('meeting-attendees-picker-free-text')).toHaveAttribute('data-active', 'true');
  await page.keyboard.press('Enter');
  await expect(guests(page)).toHaveText([/Vieras Virtanen/, new RegExp(`^${part}`)]);
  await expect(page.getByTestId('meeting-attendees-person')).toHaveCount(2);
  // Mouse.
  await picker(page).fill('Hiiri Hiltunen');
  await page.getByTestId('meeting-attendees-picker-free-text').click();
  await expect(guests(page)).toHaveCount(3);
  // A name that is in the meeting already is not offered again.
  await picker(page).fill('hiiri hiltunen');
  await expect(page.getByTestId('meeting-attendees-picker-free-text')).toHaveCount(0);
  await page.keyboard.press('Escape');

  await expect.poll(async () => (await s.meeting(s.plain)).guestNames).toEqual(['Vieras Virtanen', part, 'Hiiri Hiltunen']);
  await page.reload();
  await appReady(page);
  await expect(guests(page)).toHaveCount(3);
  // It looks different from a person: a dashed frame, and words that do not rely on the look.
  await expect(guests(page).first()).toHaveCSS('border-top-style', 'dashed');
  await expect(page.getByTestId('meeting-attendees-person').first()).toHaveCSS('border-top-style', 'solid');
  await expect(guests(page).first()).toContainText(en['meeting.guest.mark']);
  const colours = await audit(page);
  expect([colours.lowContrast, colours.hardCoded]).toEqual([[], []]);

  // Remove: one with the mouse, one with the keyboard.
  await guests(page).nth(1).getByTestId('meeting-attendees-guest-remove').click();
  await expect(guests(page)).toHaveText([/Vieras Virtanen/, /Hiiri Hiltunen/]);
  await guests(page).nth(1).getByRole('button', { name: en['meeting.guest.remove'].replace('{name}', 'Hiiri Hiltunen') }).focus();
  await page.keyboard.press('Enter');
  await expect(guests(page)).toHaveText([/Vieras Virtanen/]);

  // C2: not on the People screen, not in the default attendee picker, which has no free text.
  await page.goto('/people');
  await appReady(page);
  await expect(page.getByRole('main').getByText(SEED_PEOPLE.supplierContact).first()).toBeVisible();
  await expect(page.getByRole('main').getByText('Vieras Virtanen')).toHaveCount(0);
  await page.goto(`/meetings/series/${s.seriesId}`);
  await appReady(page);
  await expect(page.getByTestId('series-attendees-person')).toHaveCount(2);
  await page.getByTestId('series-attendees-picker').fill(part);
  await expect(page.getByTestId('series-attendees-picker-option').first()).toBeVisible();
  await page.getByTestId('series-attendees-picker').fill('Vieras Virtanen');
  await expect(page.getByTestId('series-attendees-picker-options')).toHaveCount(0);
});

test('T-066: two names typed one after the other are both kept when the server answers late', async ({ page, instance }) => {
  const s = await seeded(instance);
  await open(page, instance, `/meetings/${s.plain}`);
  await expect(page.getByTestId('meeting-attendees-person')).toHaveCount(2);
  // The page reads the meeting before each write: held, both names would start from the same version.
  await lateAnswers(page, /\/meetings\/meetings\//, 'GET', 700);
  await picker(page).focus();
  await page.keyboard.type('Yksi');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Kaksi');
  await page.keyboard.press('Enter');
  await expect(guests(page)).toHaveText([/Yksi/, /Kaksi/]);
  expect((await s.meeting(s.plain)).guestNames).toEqual(['Yksi', 'Kaksi']);
});

test('T-066 C3: "Add to People" replaces the name with the new person; one undo reverses both', async ({ page, instance }) => {
  const s = await seeded(instance);
  await open(page, instance, `/meetings/${s.newest}`);
  await expect(guests(page)).toHaveText([new RegExp(SEED_MEETINGS.guest)]);
  const people = page.getByTestId('meeting-attendees-person');
  await expect(people).toHaveCount(2);
  await guests(page).getByRole('button', { name: en['meeting.guest.addToPeople'].replace('{name}', SEED_MEETINGS.guest) }).click();
  await expect(guests(page)).toHaveCount(0);
  await expect(people).toHaveCount(3);
  await expect(people.last()).toHaveText(SEED_MEETINGS.guest);

  await page.keyboard.press('Control+z');
  await expect(guests(page)).toHaveText([new RegExp(SEED_MEETINGS.guest)]);
  await expect(people).toHaveCount(2);
  // The person is gone from the pickers too.
  await picker(page).fill(SEED_MEETINGS.guest);
  await expect(page.getByTestId('meeting-attendees-picker-option')).toHaveCount(0);
});

test('T-066 C7, C4, C9: the location is typed, changed, undone and cleared; History shows it and the free-text attendees by name', async ({ page, instance }) => {
  const s = await seeded(instance);
  await open(page, instance, `/meetings/${s.newest}`);
  const location = page.getByTestId('meeting-location');
  await expect(location).toHaveValue(SEED_MEETINGS.location);
  await location.fill('  Teams ');
  await page.keyboard.press('Enter');
  await expect(location).toHaveValue('Teams');
  await expect.poll(async () => (await s.meeting(s.newest)).location).toBe('Teams');
  await page.reload();
  await appReady(page);
  await expect(location).toHaveValue('Teams');
  await location.fill('Kahvila');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await s.meeting(s.newest)).location).toBe('Kahvila');
  await page.keyboard.press('Control+z');
  await expect(location).toHaveValue('Teams');
  await location.fill('');
  await location.blur();
  await expect.poll(async () => (await s.meeting(s.newest)).location).toBeNull();

  await guests(page).getByTestId('meeting-attendees-guest-remove').click();
  await expect(guests(page)).toHaveCount(0);
  await page.getByTestId('history-toggle').click();
  await page.getByTestId('history-version').first().click();
  const panel = page.getByTestId('history-panel');
  await expect(panel).toContainText(en['history.field.guests']);
  await expect(panel).toContainText(SEED_MEETINGS.guest);
  await page.getByTestId('history-version').nth(1).click();
  await expect(panel).toContainText(en['history.field.location']);
  await expect(panel).toContainText('Teams');
});

test('T-066 C8: the default location of a series is typed on its page', async ({ page, instance }) => {
  const s = await seeded(instance);
  await open(page, instance, `/meetings/series/${s.seriesId}`);
  const location = page.getByTestId('series-location');
  await expect(location).toHaveValue(SEED_MEETINGS.defaultLocation);
  await location.fill('Kokoushuone 2');
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => (await s.meeting(s.newest)).location)
    .toBe(SEED_MEETINGS.location);
  await page.reload();
  await appReady(page);
  await expect(location).toHaveValue('Kokoushuone 2');
});
