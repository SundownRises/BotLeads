// Fake messages in the shapes of the design spec's §9. Every name and number here is invented.

export const FORMATTED_LEAD = `*Patient Referral Details*

Patient Name: Asha Rao (Mother : Meena Rao)
Patient Age:25
Patient Contact: 9000000001
Price Per Session (₹): 2000
Remarks (if any): sleep disturbance`;

export const UPDATE_MSG = `Hi sir,

*Update*

*Patient*: Ravi Kumar
*Diagnosis:* Severe Depression with Mild Anxiety

*Baseline Assessment Date*: 22 Dec 2026
*Anxiety Score:* 21 (mild to moderate)
*Depression Score:* 21 (severe)

The patient has been thoroughly psychoeducated about EASE treatment.`;

export const OFF_FORMAT_LEAD = `Hi team ,
@919000000099
Pls contact Mr Ravi as he called me yesterday night to Book assessment for today.
Kindly call and arrange Assessment .

9000000002
Son of Mr Ravi, contact on this number pls.

@all FYI`;

export const OFF_FORMAT_MENTIONS = ['919000000099'];

export const MENTION_ONLY_CHAT = '@919000000098 please check this and call me';

export const MENTION_ONLY_MENTIONS = ['919000000098'];

export const NEAR_MISS_CHAT = 'pls call 9000000006 when free';
