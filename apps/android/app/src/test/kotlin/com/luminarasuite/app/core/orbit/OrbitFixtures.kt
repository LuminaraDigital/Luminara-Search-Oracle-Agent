package com.luminarasuite.app.core.orbit

/** Card JSON in the shapes of shared/cards/fixtures.ts. Names and numbers are example data, not product data. */
object OrbitFixtures {
    const val PROGRESS =
        """{"version":1,"kind":"progress","id":"card_prog_0001","createdAt":"2026-12-10T09:30:00Z","teammate":"Auditor","project":"example.com","step":"Reading /services","done":3,"total":7,"started":"2026-12-10T09:30:00Z"}"""
    const val PROGRESS_NOT_MEASURED =
        """{"version":1,"kind":"progress","id":"card_prog_0002","createdAt":"2026-12-10T09:35:00Z","teammate":"Auditor","project":"example.com","step":"Reading /about","done":null,"total":null,"started":null}"""
    const val APPROVAL =
        """{"version":1,"kind":"approval","id":"card_appr_0001","createdAt":"2026-12-10T09:31:00Z","requestId":"req_example_0001","teammate":"Fixer","action":"publish a title change","target":"example.com/services","why":"the current title is missing the service name","cost":{"amount":1.5,"unit":"usd"},"risk":"medium","expires":"2026-12-12"}"""
    const val APPROVAL_COST_NOT_MEASURED =
        """{"version":1,"kind":"approval","id":"card_appr_0002","createdAt":"2026-12-10T09:36:00Z","requestId":"req_example_0002","teammate":"Fixer","action":"publish a title change","target":"example.com/services","why":"the current title is missing the service name","cost":{"amount":null,"unit":"usd"},"risk":"medium","expires":null}"""
    const val RESULT =
        """{"version":1,"kind":"result","id":"card_resu_0001","createdAt":"2026-12-10T09:32:00Z","teammate":"Auditor","verdict":"Two of five checked answers named the business","evidence":[{"label":"Audit report","url":"https://luminarasuite.com/report/example"}],"checked":"2026-12-10"}"""
    const val SUGGESTION =
        """{"version":1,"kind":"suggestion","id":"card_sugg_0001","createdAt":"2026-12-10T09:33:00Z","teammate":"Coach","action":"add opening hours to the contact page","reason":"two checked answers got the hours wrong"}"""
    const val QUESTION =
        """{"version":1,"kind":"question","id":"card_ques_0001","createdAt":"2026-12-10T09:34:00Z","teammate":"Coach","question":"Which service should we promote first","options":[{"id":"implants","label":"Implants"},{"id":"whitening","label":"Whitening"}]}"""
    const val FUTURE_VERSION =
        """{"version":2,"kind":"progress","id":"card_prog_0009","createdAt":"2026-12-10T09:30:00Z","teammate":"Auditor","project":"example.com","step":"x","done":null,"total":null,"started":null}"""
    const val UNKNOWN_KIND =
        """{"version":1,"kind":"banner","id":"card_bann_0001","createdAt":"2026-12-10T09:30:00Z"}"""

    /** The nullable key `started` is omitted: the schema rejects it. */
    const val OMITTED_NULLABLE_KEY =
        """{"version":1,"kind":"progress","id":"card_prog_0003","createdAt":"2026-12-10T09:30:00Z","teammate":"Auditor","project":"example.com","step":"x","done":null,"total":null}"""
}
