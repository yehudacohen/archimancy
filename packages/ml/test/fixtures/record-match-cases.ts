// A neutral held-out record-matching set for qualifying a decision model:
// each mention names one entry of a group of near-identical entries (the
// same title, version or street in another edition, platform or city), or an
// entry that is not offered (the answer is none). Hard negatives are the
// other entries of the same group.
export interface RecordMatchGroup {
  readonly entries: readonly { readonly id: string; readonly description: string }[];
  readonly mentions: readonly { readonly text: string; readonly label: string }[];
}

export const recordMatchGroups: readonly RecordMatchGroup[] = [
  { entries: [
    { id: 'river-hc-1998', description: 'The Silent River by A. Moreau, hardcover first edition, 1998.' },
    { id: 'river-pb-2004', description: 'The Silent River by A. Moreau, paperback reissue, 2004.' },
    { id: 'river-hc-2015', description: 'The Silent River by A. Moreau, hardcover 15th anniversary edition, 2015.' }],
  mentions: [
    { text: 'Moreau - The Silent River, 2004 softcover reprint, light wear', label: 'river-pb-2004' },
    { text: 'Silent River (Moreau), original 1998 hardback, first printing', label: 'river-hc-1998' },
    { text: 'The Silent River anniversary hardcover from 2015, like new', label: 'river-hc-2015' },
    { text: 'The Silent River by A. Moreau, 2021 ebook edition', label: 'none' }] },
  { entries: [
    { id: 'lights-hc-2010', description: 'Northern Lights Over Glass by K. Ito, hardcover, 2010.' },
    { id: 'lights-pb-2012', description: 'Northern Lights Over Glass by K. Ito, paperback, 2012.' },
    { id: 'lights-audio-2010', description: 'Northern Lights Over Glass by K. Ito, unabridged audiobook read by J. Park, 2010.' }],
  mentions: [
    { text: 'K. Ito Northern Lights Over Glass audiobook CDs, narrated by J. Park', label: 'lights-audio-2010' },
    { text: 'Northern Lights Over Glass paperback (2012) by Ito', label: 'lights-pb-2012' },
    { text: 'Ito, Northern Lights Over Glass, first US hardcover 2010', label: 'lights-hc-2010' },
    { text: 'Southern Lights Under Stone by K. Ito, hardcover 2010', label: 'none' }] },
  { entries: [
    { id: 'larkspur-321-linux', description: 'Larkspur database server 3.2.1 for Linux x86-64.' },
    { id: 'larkspur-321-mac', description: 'Larkspur database server 3.2.1 for macOS on Apple silicon (arm64).' },
    { id: 'larkspur-330-linux', description: 'Larkspur database server 3.3.0 for Linux x86-64.' }],
  mentions: [
    { text: 'larkspur-server-3.3.0-linux-amd64.tar.gz', label: 'larkspur-330-linux' },
    { text: 'Larkspur 3.2.1 installer for M1/M2 Macs', label: 'larkspur-321-mac' },
    { text: 'Larkspur DB 3.2.1, x86_64 Linux build', label: 'larkspur-321-linux' },
    { text: 'Larkspur 3.2.1 for Windows x64', label: 'none' }] },
  { entries: [
    { id: 'elm14-il', description: '14 Elm Street, Springfield, Illinois 62701.' },
    { id: 'elm14-ma', description: '14 Elm Street, Springfield, Massachusetts 01103.' },
    { id: 'elm41-il', description: '41 Elm Street, Springfield, Illinois 62701.' }],
  mentions: [
    { text: 'Deliver to 14 Elm St, Springfield MA 01103', label: 'elm14-ma' },
    { text: '41 Elm St., Springfield, IL', label: 'elm41-il' },
    { text: 'fourteen Elm Street, Springfield, Illinois', label: 'elm14-il' },
    { text: '14 Elm Street, Springfield, Oregon 97477', label: 'none' }] },
  { entries: [
    { id: 'bolt-m8x40-a2', description: 'Hex bolt M8 x 40 mm, stainless steel A2.' },
    { id: 'bolt-m8x40-zinc', description: 'Hex bolt M8 x 40 mm, zinc-plated carbon steel.' },
    { id: 'bolt-m8x30-a2', description: 'Hex bolt M8 x 30 mm, stainless steel A2.' }],
  mentions: [
    { text: 'M8x30 hex bolts, A2 stainless, box of 50', label: 'bolt-m8x30-a2' },
    { text: 'zinc plated M8 x 40 hex head bolt', label: 'bolt-m8x40-zinc' },
    { text: 'Stainless A2 hex bolt, M8 thread, 40mm long', label: 'bolt-m8x40-a2' },
    { text: 'M10 x 40 mm hex bolt, stainless A4', label: 'none' }] },
  { entries: [
    { id: 'blue-lp-1972', description: 'Blue Hours by The Lanterns, original vinyl LP, 1972.' },
    { id: 'blue-cd-2009', description: 'Blue Hours by The Lanterns, remastered CD, 2009.' },
    { id: 'blue-lp-1972-jp', description: 'Blue Hours by The Lanterns, 1972 Japanese vinyl pressing with obi strip.' }],
  mentions: [
    { text: 'The Lanterns - Blue Hours (2009 remaster) compact disc', label: 'blue-cd-2009' },
    { text: 'Blue Hours LP, Japan 1972 press, obi intact', label: 'blue-lp-1972-jp' },
    { text: 'Lanterns Blue Hours 1972 original US vinyl', label: 'blue-lp-1972' },
    { text: 'The Lanterns - Blue Hours, 2018 180g vinyl reissue', label: 'none' }] },
];

/** Demonstrations from a separate group, so few-shot input never contains a held-out entry. */
export const recordMatchExamples = [
  { text: 'Kestrel kettle 1.7 litre, brushed steel, UK plug', label: 'kettle-17-steel-uk', entries: [
    { id: 'kettle-17-steel-uk', description: 'Kestrel electric kettle, 1.7 litres, brushed stainless steel, UK plug.' },
    { id: 'kettle-17-steel-eu', description: 'Kestrel electric kettle, 1.7 litres, brushed stainless steel, EU plug.' },
    { id: 'kettle-12-white-uk', description: 'Kestrel electric kettle, 1.2 litres, white plastic, UK plug.' }] },
  { text: 'Kestrel 1.2L kettle in white, three-pin UK plug', label: 'kettle-12-white-uk', entries: [
    { id: 'kettle-17-steel-uk', description: 'Kestrel electric kettle, 1.7 litres, brushed stainless steel, UK plug.' },
    { id: 'kettle-12-white-uk', description: 'Kestrel electric kettle, 1.2 litres, white plastic, UK plug.' },
    { id: 'kettle-12-white-eu', description: 'Kestrel electric kettle, 1.2 litres, white plastic, EU plug.' }] },
  { text: 'Kestrel 1.7 litre glass kettle with blue light', label: 'none', entries: [
    { id: 'kettle-17-steel-uk', description: 'Kestrel electric kettle, 1.7 litres, brushed stainless steel, UK plug.' },
    { id: 'kettle-17-steel-eu', description: 'Kestrel electric kettle, 1.7 litres, brushed stainless steel, EU plug.' },
    { id: 'kettle-12-white-uk', description: 'Kestrel electric kettle, 1.2 litres, white plastic, UK plug.' }] },
] as const;

/** Training-only groups for the adapter job; none of their entries appear in the held-out set. */
export const recordMatchTrainingGroups: readonly RecordMatchGroup[] = [
  { entries: [
    { id: 'atlas-m9-blue', description: "Atlas running shoe, men's US size 9, blue." },
    { id: 'atlas-w9-blue', description: "Atlas running shoe, women's US size 9, blue." },
    { id: 'atlas-m10-blue', description: "Atlas running shoe, men's US size 10, blue." }],
  mentions: [
    { text: "Atlas runners womens 9 in blue", label: 'atlas-w9-blue' },
    { text: "Men's Atlas running shoes, size 10 US, blue colorway", label: 'atlas-m10-blue' },
    { text: "Atlas trail shoe, men's 9, green", label: 'none' }] },
  { entries: [
    { id: 'orion-14-16-512', description: 'Orion laptop, 14-inch, 16 GB memory, 512 GB storage.' },
    { id: 'orion-14-32-1t', description: 'Orion laptop, 14-inch, 32 GB memory, 1 TB storage.' },
    { id: 'orion-16-16-512', description: 'Orion laptop, 16-inch, 16 GB memory, 512 GB storage.' }],
  mentions: [
    { text: 'Orion 16" notebook 16GB/512GB', label: 'orion-16-16-512' },
    { text: 'Orion 14 inch with 32GB RAM and 1TB SSD', label: 'orion-14-32-1t' },
    { text: 'Orion 14-inch, 8 GB, 256 GB', label: 'none' }] },
  { entries: [
    { id: 'route7-0815-weekday', description: 'Route 7 bus leaving Central Station at 08:15 on weekdays.' },
    { id: 'route7-0815-saturday', description: 'Route 7 bus leaving Central Station at 08:15 on Saturdays.' },
    { id: 'route17-0815-weekday', description: 'Route 17 bus leaving Central Station at 08:15 on weekdays.' }],
  mentions: [
    { text: 'the 8:15 number 17 from Central, Monday to Friday', label: 'route17-0815-weekday' },
    { text: 'Saturday 08:15 route 7 departure, Central Station', label: 'route7-0815-saturday' },
    { text: 'Route 7, Central Station, 09:15 weekdays', label: 'none' }] },
  { entries: [
    { id: 'gray-int-eggshell-gal', description: 'Harbor Gray interior paint, eggshell finish, 1 gallon.' },
    { id: 'gray-ext-satin-gal', description: 'Harbor Gray exterior paint, satin finish, 1 gallon.' },
    { id: 'gray-int-eggshell-qt', description: 'Harbor Gray interior paint, eggshell finish, 1 quart.' }],
  mentions: [
    { text: 'Harbor Gray eggshell, interior, quart can', label: 'gray-int-eggshell-qt' },
    { text: 'one gallon of Harbor Gray exterior satin', label: 'gray-ext-satin-gal' },
    { text: 'Harbor Gray interior flat, 5 gallon pail', label: 'none' }] },
];
