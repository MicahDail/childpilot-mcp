# ChildPilot private API map

Mapped from a read-only browser session of the ChildPilot parent portal (Ionic/Angular SPA). There is no public API or documentation. Everything here is **unofficial** and may change without notice.

Identifiers below are placeholders. The daycare document id is the daycare's display name.

## Hosts

| Host | Use |
| --- | --- |
| `https://<alias>.childpilot.com/parents` | Portal SPA |
| `https://identitytoolkit.googleapis.com` | Firebase Auth sign-in and account lookup |
| `https://securetoken.googleapis.com` | Firebase Auth token refresh |
| `https://firestore.googleapis.com` | Cloud Firestore. The portal uses WebChannel `Listen` streams; this server uses the equivalent REST API. |
| `https://us-central1-quickkidz-c0638.cloudfunctions.net` | Callable Cloud Functions (`getIcalFeedUrl`, `getMerchantSurchargeInfo`, `logClientFirestoreReads`) |
| `https://childpilot-api.firebaseapp.com` | `/api/v1/getDayCareInfo` (public daycare info by alias) |
| `https://firebasestorage.googleapis.com` | Photos and document files (URLs stored on documents) |

Firebase project: `quickkidz-c0638`.

## Login flow

1. `POST /v1/accounts:signInWithPassword?key=<public web api key>` with `{email, password, returnSecureToken: true}`.
   Response: `{idToken, refreshToken, expiresIn, localId, email, ...}`. `localId` is the Firebase uid.
2. `POST /v1/accounts:lookup?key=...` with `{idToken}` (the portal does this; not required for data access).
3. Refresh: `POST https://securetoken.googleapis.com/v1/token?key=...` with form body `grant_type=refresh_token&refresh_token=...`.
   Response: `{id_token, refresh_token, expires_in, user_id}`.
4. Firestore requests send `Authorization: Bearer <idToken>`. Security rules scope reads to the signed-in parent.

The web API key is public: it ships in the portal JavaScript and identifies the project only.

## Firestore layout

Root: `projects/quickkidz-c0638/databases/(default)/documents`.
Most data is under `daycares/{daycareName}/...`.

### Account and roster

| Path | How read | Key fields |
| --- | --- | --- |
| `users/{uid}` | get | `familyGUID`, `guardianGUID`, `daycareAlias`, `familyCheckInCode`, `role`, `daycares[]{alias, name, familyGUID, guardianGUID}` |
| `daycares/{daycareName}/users/{uid}` | get | same shape |
| `daycares/{daycareName}` | get | `name`, `alias`, `customActivities[]`, `features`, `mealTypes` |
| `daycares/{daycareName}/families/{familyGUID}` | get | `name`, `status`, `balance`, `balanceV2`, `checkInCode`, `childrenInfo[]`, `guardianInfo[]` |
| `daycares/{daycareName}/children` | query `familyGUID == F`, `isDeleted == false` | `GUID`, `fName`, `lName`, `status` (`active`/`inactive`/`graduated`), `dateOfBirth`, `classGUID[]`, `allergies`, `familyInfo.checkInCode`, `imageUrl` |

The server caches `daycareName`, `familyGUID` and the children list as the roster.

### Messages

Collection `daycares/{daycareName}/messages`.

- Teachers and Admins tab: `familyGUIDs array-contains F`, `isDeleted == false`, `orderBy date desc`, limit 20 then 40. The portal filters `isPrivateMessage` client-side for this tab.
- Admins Only tab: same plus `isPrivateMessage == true`.
- Server: one query for the family, then split by `isPrivateMessage` (`false` = teachers_and_admins, `true` = admins_only).

Fields: `GUID`, `date`, `message`, `senderName`, `senderGUID`, `fromParent`, `isPrivateMessage`, `childGUIDs[]`, `familyGUIDs[]`, `images[]`, `files[]`, `imageUrl`, `isDeleted`.
Broadcast messages list the children and families of many families; only the signed-in family's children are used for tagging.

### Activity feed, photos, daily summaries

Collection `daycares/{daycareName}/activityFeed`.

- Family feed: `familyGUIDs array-contains F`, `isDeleted == false`, `orderBy date desc`, limit 10 and growing. Per-child variants use `childGUIDs array-contains child`. A type filter adds `activityType == N`.
- Fields: `GUID`, `activityType`, `date`, `time` (HH:mm), `message`, `childGUIDs[]`, `familyGUIDs[]`, `images[]{GUID, imageUrl, smallImageUrl}`, `files[]`, `mealType`, `potty`, `napStartTime`, `napEndTime`, `roomGUID`, `initials`, `hiddenFromParentPortal`.
- `activityType`: 0 photo, 1 video, 2 meal, 3 nap, 4 reminder, 5 potty, 6 medicine, 7 incident, 8 check-in / check-out / curriculum (from the message text), others from `customActivities`.
- Room-wide entries list every child in the room; tagging keeps only family children.
- **Daily summaries** have no collection of their own. The portal's Daily Summary button opens a modal with that day's activity entries for one child (`groupedActivityLog[date]`). The server groups the feed by local day and child.

### Events and calendar

- `daycares/{daycareName}/events`: `isDeleted == false`. Fields: `GUID`, `name`, `startDate`, `endDate`, `startDateString` (M/D/YYYY), `endDateString`, `startTime`, `endTime`, `isHoliday`, `isBlackout`.
- The calendar view also queries `scheduledMeals`, `scheduledLessons` and `signups`; all were empty in the capture.
- iCal: `POST /getIcalFeedUrl` with `{data: {daycareAlias, familyGUID}}` and `Authorization: Bearer <idToken>` (the browser sends the header; without it the function returns 401). Response `{result: {url}}`, where the URL is `.../getIcalFeed?token=...`.

### Billing

- Invoices: `daycares/{daycareName}/invoices` where `familyGUID == F`, `date <= now`, `isDeleted == false`, `orderBy date asc`. Fields: `GUID`, `amount`, `balance`, `childGUID`, `childName`, `date`, `dueDate`, `description`, `items[]`, `discountAmount`, `lateFee`, `paid`, `type`, `memo`.
- Payments: `daycares/{daycareName}/payments` where `familyGUID == F`, `isDeleted == false`, `orderBy date desc`, limit 10. Fields: `GUID`, `amount`, `fee`, `date`, `paymentMethodName`, `confirmationNumber`, `payerName`, `paidInvoiceGUIDs[]`. Also has `token` fields, which the server never returns.
- Balance: `families/{familyGUID}.balance` / `balanceV2`.
- Amounts are numbers in dollars (for example an enrollment fee of 250).

### Documents and forms

- School documents: `daycares/{daycareName}/documents` where `isDeleted == false`, `orderBy createdDate desc`. Fields: `GUID`, `name`, `description`, `url`, `downloadOnly`, `isRequired`, `isPreRegRequired`, `requiresParentAndTeacherCompletion`, `isRequiredForEachChild`, `requiredByClasses[]`, `requiredForChildren[]`, `accessibleForClasses[]`, `formID`, `isFillablePDF`, `hideFromParents`, `order`.
- Family submissions and uploads: `daycares/{daycareName}/docs` where `familyGUID == F`, `isDeleted == false`, `orderBy createdDate desc`. Fields: `GUID`, `schoolDocGUID`, `formID`, `childGUID`, `name`, `url`, `createdDate`, `hasParentCompleted`, `hasTeacherCompleted`, `hideFromParents`.
- Grouping follows the bundle's `getGroupedSchoolDocs`: `downloadOnly` goes to resources; required means (`isRequired || isPreRegRequired || requiresParentAndTeacherCompletion`) and the document is required for at least one active child; everything else is optional. Completion matches family docs by `schoolDocGUID` or `formID`.
- Not replicated: the pre-registration window check and birth-date-range rules, which need extra queries and feature flags.

### Profile

- Guardians: `daycares/{daycareName}/guardians` where `familyGUID == F`, `guardianType == N`, `isDeleted == false`. `guardianType`: 0 guardian, 1 authorized pickup, 2 emergency contact. The server reads all family guardians in one query and splits by type.
- Fields: `GUID`, `fName`, `lName`, `name`, `email`, `primaryPhone`, `alternatePhone`, `relationship`, `guardianType`, address fields, `childrenInfo[]`.

## Firestore REST usage

- Get: `GET /v1/projects/quickkidz-c0638/databases/(default)/documents/{path}`
- Query: `POST /v1/projects/quickkidz-c0638/databases/(default)/documents/{parent}:runQuery` with `{structuredQuery}`. Response is an array of `{document}` rows.
- Dates are stored as Firestore timestamps and come back as RFC 3339 strings.

## Writes seen in the capture

The portal writes audit/read-log entries and calls `logClientFirestoreReads`. The server never writes and never calls those.
