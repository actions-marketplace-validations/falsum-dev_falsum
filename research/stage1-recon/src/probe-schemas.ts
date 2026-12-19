import { asyncBufferFromUrl, parquetMetadataAsync } from 'hyparquet';

interface TargetParquet {
  label: string;
  url: string;
}

const TARGETS: TargetParquet[] = [
  {
    label: 'AIDev/repository.parquet',
    url: 'https://huggingface.co/datasets/hao-li/AIDev/resolve/main/repository.parquet',
  },
  {
    label: 'AIDev/pull_request.parquet',
    url: 'https://huggingface.co/datasets/hao-li/AIDev/resolve/main/pull_request.parquet',
  },
  {
    label: 'AIDev/human_pull_request.parquet',
    url: 'https://huggingface.co/datasets/hao-li/AIDev/resolve/main/human_pull_request.parquet',
  },
  {
    label: 'AIDev/pr_commit_details.parquet',
    url: 'https://huggingface.co/datasets/hao-li/AIDev/resolve/main/pr_commit_details.parquet',
  },
  {
    label: 'AgenticPR/pr_test_patches.parquet',
    url: 'https://huggingface.co/datasets/mabujadallah/GitHub-Agentic-PR-Dataset/resolve/main/pr_test_patches.parquet',
  },
  {
    label: 'AgenticPR/pr_test_quality.parquet',
    url: 'https://huggingface.co/datasets/mabujadallah/GitHub-Agentic-PR-Dataset/resolve/main/pr_test_quality.parquet',
  },
  {
    label: 'AgenticPR/all_pull_requests.parquet',
    url: 'https://huggingface.co/datasets/mabujadallah/GitHub-Agentic-PR-Dataset/resolve/main/all_pull_requests.parquet',
  },
];

function formatBytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(2)} MB`;
}

async function probeTarget(target: TargetParquet): Promise<void> {
  try {
    const file = await asyncBufferFromUrl({ url: target.url });
    const meta = await parquetMetadataAsync(file);
    const columns = meta.schema
      .slice(1)
      .filter((col) => col.type !== undefined || col.num_children === undefined)
      .map((col) => col.name);

    console.log(`\n=== ${target.label} ===`);
    console.log(`Size: ${formatBytes(file.byteLength)} | Rows: ${Number(meta.num_rows).toLocaleString('en-US')} | RowGroups: ${meta.row_groups.length}`);
    console.log(`Columns (${columns.length}): ${columns.join(', ')}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(`\n=== ${target.label} ===`);
    console.log(`FAILED: ${message}`);
  }
}

async function main(): Promise<void> {
  console.log('Probing remote HuggingFace Parquet footers via HTTP Range requests (no full download)...');
  for (const target of TARGETS) {
    await probeTarget(target);
  }
}

await main();
