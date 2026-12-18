# How long is the wait?

> 公交候车时间 · 中英对照示例

## 随机到站

<!-- source-block: wait:01 -->

**English**

A bus arrives every ten minutes. If you reach the stop at a random time, you will wait five minutes on average.

**中文**

公交车每隔十分钟到站一次。如果你随机到达车站，平均要等五分钟。

---

## 当发车间隔不固定时

<!-- source-block: wait:02 -->

**English**

Now suppose the gaps alternate between 5 and 15 minutes. You are three times as likely to arrive during a long gap as during a short one.

**中文**

假设发车间隔变为 5 分钟和 15 分钟交替出现。你落在长间隔内的概率是落在短间隔内的三倍，因此平均候车时间变为

$$
E[W] = \frac{5}{20}\times 2.5 + \frac{15}{20}\times 7.5 = 6.25
$$

<details>
<summary>原始 LaTeX</summary>

```latex
E[W] = \frac{5}{20}\times 2.5 + \frac{15}{20}\times 7.5 = 6.25
```

</details>
