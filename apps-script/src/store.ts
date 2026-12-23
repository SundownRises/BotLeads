// What the Apps Script keeps in the Sheet.

/** One Leads tab row: Posted date | Patient name | Patient phone | Age | Gender | Condition | City. Unknown text is ''. */
export interface LeadRow { postedAt: Date; patientName: string; patientPhone: string; age: number | null; gender: 'Male' | 'Female' | null; condition: string; city: string }
/** A Leads row already in the Sheet; `rowRef` says where it is. */
export interface StoredLead extends LeadRow { rowRef: number }
/** The To check tab's "Why it's here" values. */
export type WhyText = 'Gemini unsure' | 'AI unavailable' | 'Lead but no phone found' | 'Same phone, different name';
