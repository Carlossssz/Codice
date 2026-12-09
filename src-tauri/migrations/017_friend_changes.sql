-- Drive's feed of changes, read for friends: a file shared with this account
-- shows there at once, while Drive's search ("shared with me") takes minutes.
-- token: where the feed was last read. friend_found: the friends' catalogs and
-- invitations the feed showed, as Drive described them (JSON), until the
-- feed says this account lost access to them.
CREATE TABLE friend_changes (
    account TEXT PRIMARY KEY NOT NULL,
    token TEXT NOT NULL
);

CREATE TABLE friend_found (
    account TEXT NOT NULL,
    file_id TEXT NOT NULL,
    file TEXT NOT NULL,
    PRIMARY KEY (account, file_id)
);

PRAGMA user_version = 17;
