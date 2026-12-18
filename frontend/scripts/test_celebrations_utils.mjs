import test from 'node:test';
import assert from 'node:assert/strict';
import { getUpcomingCelebrations, parseEmployeeDateParts } from '../src/utils/celebrationsUtils.ts';

test('Celebrations hides yesterday and all past birthdays immediately, shows today through +7 days (1 week ahead) only', () => {
  // Reference date: 18 Dec 2026 12:00 IST (06:30 UTC)
  const dec18 = new Date('2026-12-18T06:30:00Z');
  const employees = [
    { id: 'e1', firstName: 'Kalapana', lastName: 'Ram', dob: '1994-12-17', status: 'Active' }, // yesterday -> HIDE
    { id: 'e2', firstName: 'Jayasurya', lastName: 'V', dob: '1996-12-16', status: 'Active' },  // 2 days ago -> HIDE
    { id: 'e3', firstName: 'Selvi', lastName: 'A', dob: '1992-12-10', status: 'Active' },      // 8 days ago -> HIDE
    { id: 'e4', firstName: 'Today', lastName: 'Star', dob: '1995-12-18', status: 'Active' },   // today (0d) -> SHOW #1
    { id: 'e5', firstName: 'Tomorrow', lastName: 'Emp', dob: '1997-12-19', status: 'Active' }, // tomorrow (1d) -> SHOW #2
    { id: 'e6', firstName: 'Week', lastName: 'Ahead', dob: '1993-12-25', status: 'Active' },   // exactly 7d ahead -> SHOW #3
    { id: 'e7', firstName: 'Too', lastName: 'Early', dob: '1993-12-26', status: 'Active' },    // 8d ahead -> HIDE
    { id: 'e8', firstName: 'Inactive', lastName: 'User', dob: '1995-12-18', status: 'Inactive' }, // inactive -> HIDE
  ];

  const items = getUpcomingCelebrations(employees, { now: dec18 });
  assert.deepEqual(
    items.map((c) => ({ name: c.name, daysUntil: c.daysUntil, dateStr: c.dateStr, isToday: c.isToday })),
    [
      { name: 'Today Star', daysUntil: 0, dateStr: 'Today', isToday: true },
      { name: 'Tomorrow Emp', daysUntil: 1, dateStr: '19/12', isToday: false },
      { name: 'Week Ahead', daysUntil: 7, dateStr: '25/12', isToday: false },
    ]
  );
  assert.equal(items[0].label, 'Birthday Today! 🎂');
  assert.equal(items[1].label, 'Birthday Tomorrow 🎂');
  assert.equal(items[2].label, 'Birthday on 25/12 🎂');

  // Next day (19 Dec 2026): "Today Star" (18/12) MUST NOT SHOW anymore!
  const dec19 = new Date('2026-12-19T06:30:00Z');
  const nextDayItems = getUpcomingCelebrations(employees, { now: dec19 });
  assert.equal(nextDayItems.some((c) => c.name === 'Today Star'), false);
  assert.equal(nextDayItems[0].name, 'Tomorrow Emp');
  assert.equal(nextDayItems[0].isToday, true);
  assert.equal(nextDayItems.some((c) => c.name === 'Too Early'), true); // now 7 days away!
});

test('Celebrations supports cross-year rollover (Dec 28 -> Jan 2) and Work Anniversary year increments', () => {
  const dec28 = new Date('2026-12-28T06:30:00Z');
  const employees = [
    { id: 'y1', firstName: 'NewYear', lastName: 'Bday', dob: '1995-01-02T00:00:00.000Z', status: 'Active' }, // +5d -> SHOW
    { id: 'y2', firstName: 'Work', lastName: 'Vet', joiningDate: '03/01/2024', status: 'Active' }, // +6d -> 3 Years (2027-2024)
    { id: 'y3', firstName: 'Fresh', lastName: 'Hire', joiningDate: '2027-01-02', status: 'Active' }, // 0 years -> HIDE
    { id: 'y4', firstName: 'Past', lastName: 'Dec', dob: '1990-12-27', status: 'Active' }, // yesterday -> HIDE
  ];

  const items = getUpcomingCelebrations(employees, { now: dec28 });
  assert.deepEqual(
    items.map((c) => ({ name: c.name, type: c.type, daysUntil: c.daysUntil, label: c.label })),
    [
      { name: 'NewYear Bday', type: 'Birthday', daysUntil: 5, label: 'Birthday on 02/01 🎂' },
      { name: 'Work Vet', type: 'Anniversary', daysUntil: 6, label: '3 Years Work Anniversary on 03/01 🎉' },
    ]
  );
});

test('parseEmployeeDateParts handles ISO, timestamp, and DD/MM/YYYY formats', () => {
  assert.deepEqual(parseEmployeeDateParts('1998-12-20'), { year: 1998, month: 12, day: 20 });
  assert.deepEqual(parseEmployeeDateParts('1998-12-20T00:00:00.000Z'), { year: 1998, month: 12, day: 20 });
  assert.deepEqual(parseEmployeeDateParts('20/12/1998'), { year: 1998, month: 12, day: 20 });
  assert.deepEqual(parseEmployeeDateParts('20-12-1998'), { year: 1998, month: 12, day: 20 });
});
