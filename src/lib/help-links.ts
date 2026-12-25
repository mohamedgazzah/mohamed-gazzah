/**
 * The "How can I help" page's links (DECISIONS.md, item 120). Each was opened and read on the day
 * below, at its own site, except where a site refused automated reading: then its address was
 * confirmed on the organization's own domain (tips.fbi.gov on fbi.gov's field-office pages, CAIR's
 * home page, the Yemen Relief and Reconstruction Foundation's donate page). Check them again before
 * changing this list; leave out a link that no longer reads as described.
 */

export type HelpLink = {
  /** The visible words, which start its full name, so speech input can say what it sees. */
  label: string
  href: string
  /** The full name for assistive technology when the label alone is ambiguous ("Donate"). */
  name?: string
}

export type HelpEntry = {
  name: string
  what: string
  links: HelpLink[]
}

export type HelpSection = {
  id: string
  title: string
  lead: string
  entries: HelpEntry[]
}

/** The day every link was checked. */
export const HELP_LINKS_CHECKED = '2026-12-24'

export const HELP_SECTIONS: HelpSection[] = [
  {
    id: 'report',
    title: 'Report an incident',
    lead: 'If you or someone else is in danger now, call 911 first. Then report what happened: to the police, and to the groups below, which document incidents and can help.',
    entries: [
      {
        name: 'The FBI',
        what: 'Hate crimes and threats are federal crimes. Report them online, or by phone at 1-800-CALL-FBI (1-800-225-5324).',
        links: [
          { label: 'FBI tip form', href: 'https://tips.fbi.gov/' },
          { label: 'Call 1-800-225-5324', href: 'tel:+18002255324', name: 'Call 1-800-225-5324, the FBI' },
        ],
      },
      {
        name: 'U.S. Department of Justice, Civil Rights Division',
        what: 'Reports of civil rights violations, including discrimination because of religion at work, at school, in housing or by police.',
        links: [{ label: 'Report a civil rights violation', href: 'https://civilrights.justice.gov/report/' }],
      },
      {
        name: 'Council on American-Islamic Relations (CAIR)',
        what: 'The Muslim civil rights group takes confidential reports of anti-Muslim bias and hate, and its chapters in many states offer legal help. Use “Report an Incident” on its home page.',
        links: [{ label: 'CAIR', href: 'https://www.cair.com/', name: 'CAIR, where its home page links to its incident report' }],
      },
      {
        name: 'Muslim Public Affairs Council (MPAC)',
        what: 'Its Stop Anti-Muslim Hate page takes incident reports, follows up, and lists security guidance for mosques.',
        links: [{ label: 'Stop Anti-Muslim Hate', href: 'https://www.mpac.org/stopantimuslimhate' }],
      },
      {
        name: 'This record',
        what: 'Tell the editors about an incident so it can be documented here. Only editors see what you send; a published record never includes your name, contact details or exact address.',
        links: [{ label: 'Report an incident', href: '/report', name: 'Report an incident to this record' }],
      },
    ],
  },
  {
    id: 'support',
    title: 'Get help after an attack',
    lead: 'Free legal help, counseling and support for people targeted for being Muslim, or for being seen as Muslim.',
    entries: [
      {
        name: 'Muslim Legal Fund of America (MLFA)',
        what: 'A legal fund for civil rights cases, among others. Anyone can apply for legal help online; its lawyers review each case before taking it.',
        links: [
          { label: 'Apply for legal help', href: 'https://mlfa.org/application-for-legal-assistance/' },
          { label: 'Donate', href: 'https://mlfa.org/donate', name: 'Donate to the Muslim Legal Fund of America' },
        ],
      },
      {
        name: 'Muslim Advocates',
        what: 'A national legal group that tracks anti-Muslim hate crimes and represents victims and their families in court.',
        links: [
          { label: 'Its hate crimes work', href: 'https://muslimadvocates.org/issue/hate-crimes/', name: 'Its hate crimes work, at Muslim Advocates' },
          { label: 'Donate', href: 'https://muslimadvocates.org/donate/', name: 'Donate to Muslim Advocates' },
        ],
      },
      {
        name: 'American-Arab Anti-Discrimination Committee (ADC)',
        what: 'Free legal help with hate crimes, discrimination at work or school, and immigration, through an online form.',
        links: [{ label: 'Contact ADC Legal', href: 'https://adc.org/legal-assistance/' }],
      },
      {
        name: 'Sikh Coalition',
        what: 'Legal help for Sikhs facing bias or discrimination, and reports of hate incidents.',
        links: [{ label: 'Legal help', href: 'https://www.sikhcoalition.org/legal-help/', name: 'Legal help from the Sikh Coalition' }],
      },
      {
        name: 'Khalil Center',
        what: 'Counseling rooted in Islamic principles, for individuals, couples and families, with financial help for those who cannot pay. Therapy is offered in the states where it is licensed.',
        links: [
          {
            label: 'Counseling services',
            href: 'https://khalilcenter.com/mental-health-services/counseling-services',
            name: 'Counseling services at the Khalil Center',
          },
        ],
      },
      {
        name: 'Muslim Wellness Foundation',
        what: 'Programs, training and research for healing and emotional well-being in American Muslim communities.',
        links: [{ label: 'Muslim Wellness Foundation', href: 'https://www.muslimwellness.com/' }],
      },
      {
        name: 'VictimConnect Resource Center',
        what: 'A confidential helpline for victims of any crime: emotional support, information and referrals, by phone, text or chat on weekdays, at 1-855-4VICTIM (855-484-2846).',
        links: [
          { label: 'Get help', href: 'https://victimconnect.org/get-help/', name: 'Get help from VictimConnect' },
          { label: 'Call 855-484-2846', href: 'tel:+18554842846', name: 'Call 855-484-2846, VictimConnect' },
        ],
      },
    ],
  },
  {
    id: 'gaza',
    title: 'Give to Gaza',
    lead: 'US charities sending food, medical care and relief into Gaza.',
    entries: [
      {
        name: 'Anera',
        what: 'A US nonprofit working in Palestine since 1968. In Gaza it distributes food and runs programs for displaced families.',
        links: [{ label: 'Donate for Gaza', href: 'https://www.anera.org/where-we-work/palestine/gaza/', name: 'Donate for Gaza to Anera' }],
      },
      {
        name: 'Palestine Children’s Relief Fund (PCRF)',
        what: 'A children’s medical charity. Its Gaza Relief and Recovery campaign funds medical aid and treatment, food and water, and the rebuilding of health facilities.',
        links: [
          {
            label: 'Donate for Gaza',
            href: 'https://pcrf1.app.neoncrm.com/campaigns/2023-gaza-relief--recovery',
            name: 'Donate for Gaza to the Palestine Children’s Relief Fund',
          },
        ],
      },
      {
        name: 'World Food Program USA',
        what: 'Supports the UN World Food Programme, which gives families across Gaza wheat flour, hot meals and food boxes.',
        links: [{ label: 'Donate for Gaza', href: 'https://wfpusa.org/place/gaza/', name: 'Donate for Gaza to World Food Program USA' }],
      },
    ],
  },
  {
    id: 'sudan',
    title: 'Give to Sudan',
    lead: 'Charities bringing health care and food to people displaced by the war in Sudan.',
    entries: [
      {
        name: 'Sudanese American Physicians Association (SAPA)',
        what: 'Sudanese American physicians delivering health care, medicines and food to displaced families in Sudan.',
        links: [
          {
            label: 'Hope for Sudan',
            href: 'https://sapa-usa.org/hope-for-sudan/',
            name: 'Hope for Sudan, the Sudanese American Physicians Association’s appeal',
          },
        ],
      },
      {
        name: 'International Rescue Committee (IRC)',
        what: 'A humanitarian aid group that has worked in Sudan since 1981, from six offices there.',
        links: [{ label: 'Donate for Sudan', href: 'https://www.rescue.org/country/sudan', name: 'Donate for Sudan to the International Rescue Committee' }],
      },
      {
        name: 'World Food Program USA',
        what: 'Supports the UN World Food Programme, which says it reaches about four million people in Sudan each month.',
        links: [{ label: 'Donate for Sudan', href: 'https://wfpusa.org/place/sudan/', name: 'Donate for Sudan to World Food Program USA' }],
      },
    ],
  },
  {
    id: 'yemen',
    title: 'Give to Yemen',
    lead: 'Charities bringing food, medical care and relief to families in Yemen.',
    entries: [
      {
        name: 'Yemen Relief and Reconstruction Foundation',
        what: 'A US charity focused on Yemen that funds food, medical aid and support for orphans.',
        links: [{ label: 'Donate', href: 'https://yemenfoundation.org/donate/', name: 'Donate to the Yemen Relief and Reconstruction Foundation' }],
      },
      {
        name: 'International Rescue Committee (IRC)',
        what: 'Working in Yemen since 2012: health, nutrition, clean water, livelihoods and protection.',
        links: [{ label: 'Donate for Yemen', href: 'https://www.rescue.org/country/yemen', name: 'Donate for Yemen to the International Rescue Committee' }],
      },
      {
        name: 'World Food Program USA',
        what: 'Supports the UN World Food Programme, which gives food, cash aid and malnutrition treatment to children and mothers in Yemen.',
        links: [{ label: 'Its work in Yemen', href: 'https://wfpusa.org/place/yemen/', name: 'Its work in Yemen, at World Food Program USA' }],
      },
      {
        name: 'CARE',
        what: 'A humanitarian group working in Yemen since 1992, with emergency relief and longer-term aid.',
        links: [{ label: 'Its work in Yemen', href: 'https://www.care.org/our-work/where-we-work/yemen/', name: 'Its work in Yemen, at CARE' }],
      },
    ],
  },
]
