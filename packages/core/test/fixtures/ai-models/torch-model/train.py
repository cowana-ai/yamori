import os

import numpy as np
import torch

from model import Net, NetConfig

data_dir = "data"
train_data = np.memmap(os.path.join(data_dir, "train.bin"), dtype=np.uint16, mode="r")
model = Net(NetConfig(n_layer=6))
optimizer = torch.optim.AdamW(model.parameters(), lr=3e-4)
for step in range(100):
    x = torch.tensor(train_data[:64])
    loss = model(x).sum()
    loss.backward()
    optimizer.step()
    optimizer.zero_grad()
torch.save(model.state_dict(), os.path.join("out", "ckpt.pt"))
