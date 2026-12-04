"""Local trusted server operator only. Never exposes token issuance over HTTP."""
import argparse
from pathlib import Path
from initialization import connect_database
from agent_api import install_schema, issue_token
def main():
    p=argparse.ArgumentParser()
    p.add_argument("--db",required=True,type=Path)
    sub=p.add_subparsers(dest="command",required=True)
    issue=sub.add_parser("issue")
    issue.add_argument("username")
    issue.add_argument("--scopes",nargs="+",required=True)
    issue.add_argument("--ttl",type=int,default=86400)
    revoke=sub.add_parser("revoke");revoke.add_argument("id")
    sub.add_parser("list")
    args=p.parse_args()
    with connect_database(args.db) as conn:
        install_schema(conn)
        if args.command=="issue":
            token_id,secret=issue_token(conn,args.username,args.scopes,args.ttl)
            print("Token ID:",token_id)
            print("Bearer token (shown once):",secret)
        elif args.command=="revoke":
            conn.execute("UPDATE agent_tokens SET revoked=1 WHERE id=?",(args.id,))
        else:
            for row in conn.execute("SELECT t.id,u.username,t.scopes,t.expires_at,t.revoked FROM agent_tokens t JOIN users u ON u.id=t.user_id"):
                print(dict(row))
if __name__=="__main__": main()
