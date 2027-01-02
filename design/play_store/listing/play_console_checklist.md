# Play Console checklist

Based on Google's help pages as read on 2 January 2027. Items marked **Decide** need the owner's answer.

## 1. Before you upload the build

- [ ] Declare the app as a monitoring app. Google requires this line in the manifest, directly under `<manifest>`, in every version on every track. It is **not in the manifest yet**. [Source](https://support.google.com/googleplay/android-developer/answer/12955211)

  ```xml
  <meta-data android:name="isMonitoringTool" android:value="child_monitoring" />
  ```

- [ ] Check the other rules for monitoring apps: a persistent notification while it runs, and a store description that says it monitors. The descriptions in this folder do. [Policy](https://support.google.com/googleplay/android-developer/answer/9888380)
- [ ] If this is a personal developer account created after 13 November 2023, run a closed test with at least 12 testers for 14 days first. [Source](https://support.google.com/googleplay/android-developer/answer/14151465)

## 2. Main store listing

- [ ] Name, short and full description: `listing_id.md` and `listing_en.md`
- [ ] Graphics: see `../README.md`
- [ ] Alt text: `alt_text.md`
- [ ] Preview video: one YouTube link per language, public or unlisted, ads off, embedding allowed, not age-restricted. [Source](https://support.google.com/googleplay/android-developer/answer/9866151)
- [ ] Contact email: support@tursinalabs.com

## 3. App content

[Source for the list of forms](https://support.google.com/googleplay/android-developer/answer/9859455)

| Form | Suggested answer |
| --- | --- |
| Privacy policy | https://www.tursinalabs.com/pulangaman/privacy |
| Ads | No ads |
| App access | All features need sign-in. Give the reviewer a parent test phone number with a fixed OTP, plus steps for the child side. Try them on a clean phone first. Enter them only in Play Console, never in this repository. |
| Content rating | Answer the questionnaire truthfully. Say yes to sharing the user's location with other users. Mention messages within the family, and the community safety reports under More. |
| Target audience | **Decide.** See below. |
| Data safety | See section 4. |
| News, government, financial and health declarations | None of these fit the features in this release. |

**Target audience.** Parents choose and set up the app, and children use one side of it.

- Selecting any group under 13 brings in the Families policy. An app made only for children may not request location, so never select only child groups. [Families policy](https://support.google.com/googleplay/android-developer/answer/9893335)
- Selecting only 18 and over is simpler. Then leave **Restrict Minor Access** off, because it stops minors from installing the app. Google may still decide that the listing appeals to children. [Target audience](https://support.google.com/googleplay/android-developer/answer/9867159)
- Inaccurate answers can lead to removal, so the choice must match how the app is really used.

## 4. Data safety

Taken from the published privacy policy. Check it against the release build before you submit. [Source](https://support.google.com/googleplay/android-developer/answer/10787469)

| Data type | Collected | Why |
| --- | --- | --- |
| Name | Yes | Account, app function |
| Phone number | Yes | Sign-in, emergency contacts |
| Email | Yes, optional | Account |
| User IDs | Yes | Account |
| Precise location | Yes, also in the background on the child's phone | Live map, zone alerts, panic alert |
| Approximate location | Yes | App function |
| Other in-app messages | Yes | Quick updates within the family |
| App interactions | Yes, parents and guardians only | Analytics |
| Other app activity (use of other apps) | Yes, on the child's phone | Screen time for parents |
| Crash logs and diagnostics | Yes | Fixing crashes |
| Device or other IDs | Yes | Push notifications |

- Encrypted in transit: yes
- Users can request deletion: yes, https://www.tursinalabs.com/pulangaman/account-deletion
- Data sold or used for ads: no
- Sharing: Firebase, hosting and maps work as service providers. Check the form's own definition of sharing for what one family member sees of another.

## 5. Permission declarations, each with a video

These are separate from the promo video. Record them on a real phone with the release build and sample data. Unlisted YouTube links or Drive links work.

| Declaration | What the video must show |
| --- | --- |
| Background location ([source](https://support.google.com/googleplay/android-developer/answer/9799150)) | 30 seconds or less. The in-app disclosure, the permission prompt, then a zone alert that arrives while the child's app is closed. Declare one main feature: arrival and departure alerts. |
| Accessibility service ([source](https://support.google.com/googleplay/android-developer/answer/10964491)) | The in-app disclosure and consent, switching the service on, then a blocked app being closed. It is not an accessibility tool, so do not declare it as one. |
| Foreground service: location ([source](https://support.google.com/googleplay/android-developer/answer/13392821)) | Tracking on, with the notification visible on the child's phone. |
| Foreground service: special use (same source) | The screen-time service running, with its notification. |
| Full-screen intent | A reminder that fills the child's screen at its set time. |

Suggested text for background location:

> PulangAman uses the child's location in the background so that parents receive an alert when the child arrives at or leaves a safe zone such as home or school, even when the app is closed. Without it, no alert is sent while the child's phone is in their bag.

## 6. Last check

- [ ] Account deletion works in the app and at the web address above
- [ ] The release notes match the features in the build
- [ ] The child's phone shows the disclosure before the location prompt
