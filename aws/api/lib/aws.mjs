// The only file that talks to the AWS SDK. Tests replace it.

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  BatchGetCommand, DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand,
  TransactWriteCommand, UpdateCommand
} from "@aws-sdk/lib-dynamodb";
import { DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";
import { presign } from "./sigv4.mjs";

export function createDdb() {
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
  const send = Command => params => client.send(new Command(params));
  return {
    get: send(GetCommand), put: send(PutCommand), update: send(UpdateCommand), delete: send(DeleteCommand),
    query: send(QueryCommand), batchGet: send(BatchGetCommand), transactWrite: send(TransactWriteCommand)
  };
}

export function createS3({ bucket, region, env = process.env }) {
  const client = new S3Client({});
  const host = `${bucket}.s3.${region}.amazonaws.com`;
  const sign = (method, key, expires, extra) => presign({
    method, host, key, region, expires, ...extra,
    credentials: { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY, sessionToken: env.AWS_SESSION_TOKEN }
  });
  return {
    presignPut: (key, expires, headers) => sign("PUT", key, expires, { headers }),
    presignGet: (key, expires, query) => sign("GET", key, expires, { query }),
    async head(Key) {
      try {
        const out = await client.send(new HeadObjectCommand({ Bucket: bucket, Key, ChecksumMode: "ENABLED" }));
        return { size: out.ContentLength, sha256: out.ChecksumSHA256 };
      } catch (error) {
        if (error.name === "NotFound" || error.$metadata?.httpStatusCode === 404) return null;
        throw error;
      }
    },
    async read(Key, bytes) {
      const out = await client.send(new GetObjectCommand({ Bucket: bucket, Key, Range: `bytes=0-${bytes - 1}` }));
      return Buffer.from(await out.Body.transformToByteArray());
    },
    async remove(list) {
      const out = await client.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: list.map(Key => ({ Key })), Quiet: true } }));
      if (out.Errors?.length) throw new Error("DeleteFailed");
    }
  };
}

export function createQueue(url) {
  const client = new SQSClient({});
  return { thumbnail: message => client.send(new SendMessageCommand({ QueueUrl: url, MessageBody: JSON.stringify(message) })) };
}
