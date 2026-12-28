/**
 * Banks a bank account may belong to. `value` is what is stored in
 * Employee.bankName. Keep in step with erpfront/src/lib/ethiopianBanks.ts
 * (tests/guardBankAccounts.check.ts compares the two lists).
 */
export const ETHIOPIAN_BANKS: { value: string; names: string[] }[] = [
  { value: 'CBE', names: ['Commercial Bank of Ethiopia', 'Commercial Bank of Ethiopia (CBE)', 'የኢትዮጵያ ንግድ ባንክ', 'ንግድ ባንክ'] },
  { value: 'Awash', names: ['Awash Bank', 'Awash International Bank', 'አዋሽ ባንክ', 'አዋሽ'] },
  { value: 'Dashen', names: ['Dashen Bank', 'ዳሽን ባንክ', 'ዳሽን'] },
  { value: 'Abyssinia', names: ['Bank of Abyssinia', 'Abyssinia Bank', 'BOA', 'አቢሲኒያ ባንክ', 'አቢሲኒያ'] },
  { value: 'Nib', names: ['Nib International Bank', 'Nib Bank', 'ንብ ባንክ', 'ንብ ኢንተርናሽናል ባንክ'] },
  { value: 'Coopbank', names: ['Cooperative Bank of Oromia', 'Cooperative Bank of Oromia (Coopbank)', 'CBO'] },
  { value: 'Hibret', names: ['Hibret Bank', 'Hibret Bank (formerly United Bank)', 'United Bank', 'ኅብረት ባንክ', 'ህብረት ባንክ'] },
  { value: 'Birhan', names: ['Berhan Bank', 'Birhan Bank', 'Berhan', 'ብርሃን ባንክ'] },
  { value: 'Zemen', names: ['Zemen Bank', 'ዘመን ባንክ'] },
  { value: 'Abay', names: ['Abay Bank', 'አባይ ባንክ', 'ዓባይ ባንክ'] },
  { value: 'Bunna', names: ['Bunna Bank', 'ቡና ባንክ'] },
  { value: 'Gadaa', names: ['Gadaa Bank'] },
  { value: 'Oromia', names: ['Oromia Bank', 'Oromia International Bank', 'ኦሮሚያ ባንክ'] },
  { value: 'Wegagen', names: ['Wegagen Bank', 'ወጋገን ባንክ'] },
  { value: 'ENAT', names: ['Enat Bank', 'እናት ባንክ'] },
  { value: 'Siinqee', names: ['Siinqee Bank', 'Sinqee Bank'] },
  { value: 'Tsedey', names: ['Tsedey Bank', 'ፀደይ ባንክ'] },
  { value: 'Shabelle', names: ['Shabelle Bank'] },
  { value: 'Rammis', names: ['Rammis Bank'] },
  { value: 'Ahadu', names: ['Ahadu Bank', 'አሐዱ ባንክ'] },
  { value: 'TeleBirr', names: ['telebirr', 'telebirr (Ethio Telecom)', 'ቴሌብር'] },
];

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

const BY_NAME = new Map<string, string>();
for (const bank of ETHIOPIAN_BANKS) for (const name of [bank.value, ...bank.names]) BY_NAME.set(plain(name), bank.value);

/** The stored short name for a bank written in any known way; null when it is not a known bank. */
export const bankValue = (written: unknown): string | null => BY_NAME.get(plain(String(written ?? ''))) ?? null;
