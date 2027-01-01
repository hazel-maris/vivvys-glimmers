#!/usr/bin/env python3
"""Save every photo in one album (as it is now) to a folder.

S3 folders show where a photo was first added, not which albums it's in
today, so this follows the album's memberships in DynamoDB. Uses the AWS
command line, signed in as an administrator. Read-only.

    python3 aws/tools/export_album.py STACK_NAME OWNER_ID ALBUM_ID OUTPUT_FOLDER
"""
import json
import pathlib
import re
import subprocess
import sys


def aws(*args):
    out = subprocess.run(["aws", "--region", "us-east-2", "--output", "json", *args], check=True, capture_output=True, text=True).stdout
    return json.loads(out) if out.strip() else {}


def main(stack, owner, album, folder):
    for value in (owner, album):
        if not re.fullmatch(r"[0-9a-f-]{36}", value):
            sys.exit(f"Not an id: {value}")
    outputs = {o["OutputKey"]: o["OutputValue"] for o in aws("cloudformation", "describe-stacks", "--stack-name", stack)["Stacks"][0]["Outputs"]}
    table, bucket = outputs["TableName"], outputs["PhotoBucketName"]
    members = aws("dynamodb", "query", "--table-name", table, "--key-condition-expression", "pk = :p AND begins_with(sk, :m)",
                  "--expression-attribute-values", json.dumps({":p": {"S": f"U#{owner}#A#{album}"}, ":m": {"S": "M#"}}))["Items"]
    target = pathlib.Path(folder)
    target.mkdir(parents=True, exist_ok=True)
    saved = older = 0
    for member in members:
        ref = member["ref"]["S"]
        if ref.startswith("legacy:"):
            older += 1  # still in Supabase Storage
            continue
        photo = aws("dynamodb", "get-item", "--table-name", table, "--key", json.dumps({"pk": {"S": f"U#{owner}"}, "sk": {"S": f"PHOTO#{ref[4:]}"}})).get("Item")
        if not photo:
            continue
        # The id keeps photos with the same name apart.
        name = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", photo["name"]["S"])
        aws("s3", "cp", f"s3://{bucket}/{photo['key']['S']}", str(target / f"{ref[4:12]}-{name}"), "--only-show-errors")
        saved += 1
    print(f"{saved} photos saved to {target}. {older} older photos are in Supabase and weren't included.")


if __name__ == "__main__":
    main(*sys.argv[1:]) if len(sys.argv) == 5 else sys.exit(__doc__)
