// 页面内的任务队列：批量上传和手动解析共用名额，最多同时处理 3 份简历。

/** 创建先进先出的队列；单个任务失败只拒绝自己的 Promise，后续任务继续执行。 */
export function createTaskQueue(concurrency: number) {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error("并发数量必须是正整数");
  }

  let running = 0;
  const waiting: Array<() => void> = [];

  /** 有空闲名额时启动等待任务；运行中的任务结束后会再次调用此函数。 */
  function drain() {
    while (running < concurrency && waiting.length > 0) {
      waiting.shift()!();
    }
  }

  return {
    /** 将任务放入队列，返回它自己的执行结果，调用方负责展示失败原因。 */
    run<T>(task: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        waiting.push(() => {
          running += 1;
          // Promise.resolve 也能接住任务在第一个 await 之前同步抛出的错误。
          Promise.resolve().then(task).then(resolve, reject).finally(() => {
            running -= 1;
            drain();
          });
        });
        drain();
      });
    },
  };
}
