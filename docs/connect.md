# Sessions from other software

Another program can open a Lume session for one of its people, with one request. FABBRO, an ERP or a ticketing tool never see the picture nor the conversation: they get two links and, later, what happened.

## The key

An owner or administrator creates it in the panel, in **Ajustes**, and sees it once. It acts for the whole company, so it lives in the server of the other program, never in a page. Deleting it stops it at once.

```
Authorization: Bearer lume_...
```

The address is `https://api.lumeapp.es/v1/connect`.

## Open a session

```http
POST /v1/connect/sessions
Idempotency-Key: ticket-2041-1

{
  "technician": { "email": "marta@empresa.example", "name": "Marta Ruiz" },
  "clientName": "Ana Prieto",
  "externalRef": "INC-2041"
}
```

`clientName` and `externalRef` can be left out. The same `Idempotency-Key` with the same body returns the same session, so a retry is safe. The answer:

```json
{
  "technicianUrl": "https://app.lumeapp.es/session/ABC23#acceso=...",
  "session": {
    "id": "cmjr3k2v80001",
    "code": "ABC23",
    "status": "PENDING",
    "customerUrl": "https://lumeapp.es/ABC23",
    "externalRef": "INC-2041",
    "expiresAt": "2027-01-11T09:15:00.000Z"
  }
}
```

- `technicianUrl` opens the room for that person, without signing in, and only this session. It is a key: open it for them in a new tab and do not store it.
- `session.customerUrl` is for the customer.

The technician does not need an account. If there is none with that email it is created, without a company: whoever opens a link does not become part of the team. That takes an invitation.

## Afterwards

| Request                                         | What it gives                                                                                    |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `GET /v1/connect/sessions?externalRef=INC-2041` | the sessions with that reference, newest first. `limit` up to 100 and `cursor` for the next ones |
| `GET /v1/connect/sessions/:id`                  | `status`, times, `durationSeconds`, `outcome`, `summary` and `rating`                            |
| `POST /v1/connect/sessions/:id/technician-link` | another link for the technician, if the first one expired                                        |
| `POST /v1/connect/sessions/:id/end`             | ends it for both                                                                                 |

`status` is `PENDING` while the customer has not entered, `ACTIVE` from then on, `ENDED` when it is over and `CANCELLED` when it ended without anybody having used its code.

`outcome` is `RESOLVED`, `PENDING` or `UNRESOLVED`, as the technician leaves it, and `null` until then.

There are no calls back. Ask for the session when its page is opened, or every minute while it is active.

If the technician belongs to the company, they or whoever runs it can hand the open session over to a colleague in Lume. From then on `technicianName` is the colleague's, the first link stops working and asking for another one answers 409: the colleague goes on from their own panel.

## Inside a page

The customer's side can be shown in a frame by the sites named in `frame-ancestors` of `render.yaml` (today, FABBRO). It needs:

```html
<iframe
  src="https://lumeapp.es/ABC23?lang=pt"
  allow="display-capture https://lumeapp.es; camera https://lumeapp.es; microphone https://lumeapp.es"
  referrerpolicy="no-referrer"
></iframe>
```

`?lang=` takes `es`, `pt` or `en`. Without it, the browser decides. The technician's room cannot be framed.

## Limits

10 requests a second and 300 a minute for each key. An error is always `{ "message": "..." }` with the usual status: 400 for a request that is wrong, 401 for a key that is not valid, 404 for a session that does not exist or is of another company, 409 when it can no longer be done, 429 when it is too much.
